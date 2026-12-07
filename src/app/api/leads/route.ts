import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { sendApplicationToAdminTelegram } from "@/lib/telegramNotifications";
import { validateTelegramInitData } from "@/lib/telegramServer";
import { resolveVerifiedCustomerContext } from "@/lib/customerAuth";
import { getMonetizationSettings } from "@/lib/monetization/settings";

const DEDUP_WINDOW_MS = 60 * 1000; // 60 seconds deduplication window
const INQUIRY_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes rate limit window for inquiries
const MAX_INQUIRIES_PER_WINDOW = 5;

// Trusted Client IP resolution (never trust arbitrary client x-forwarded-for prefixes)
function getTrustedClientIp(req: NextRequest): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for");
  if (vercelIp) return vercelIp.split(",")[0].trim();

  const cfIp = req.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();

  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();

  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const hops = fwd.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }

  return (req as any).ip || "127.0.0.1";
}

function computeIpHash(req: NextRequest): string {
  const ip = getTrustedClientIp(req);
  const salt = process.env.SUPABASE_SERVICE_ROLE_KEY || "angren_estate_ip_salt_2026";
  return crypto.createHmac("sha256", salt).update(ip).digest("hex").slice(0, 32);
}

export async function POST(req: NextRequest) {
  try {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid JSON body" },
        { status: 400 }
      );
    }

    const {
      property_id: rawPropertyId,
      type,
      property_title: rawTitle,
      property_slug: rawSlug,
      realtor_id: rawRealtorId,
      client_name,
      client_phone,
      message,
      device = "Desktop",
      traffic_source = "Direct",
      metadata = {},
    } = body;

    const validTypes = ["phone", "telegram", "inquiry", "property_listing_request"];
    if (!type || !validTypes.includes(type)) {
      return NextResponse.json(
        { success: false, error: "type must be phone, telegram, inquiry, or property_listing_request" },
        { status: 400 }
      );
    }

    const isListingRequest =
      type === "property_listing_request" ||
      metadata?.lead_type === "property_listing_request" ||
      metadata?.request_type === "property_listing_request";

    // With monetization on, a listing goes only through /api/listings/submissions (one free
    // listing per profile, price, moderation). The old request form must not bypass it.
    if (isListingRequest) {
      const mon = await getMonetizationSettings().catch(() => null);
      if (mon?.enabled) {
        return NextResponse.json(
          {
            success: false,
            error: "use_listing_form",
            message: {
              uz: "E’lon berish uchun «E’lon berish» formasidan foydalaning",
              ru: "Для размещения объявления используйте форму «Разместить объявление»",
            },
          },
          { status: 409 }
        );
      }
    }

    // Support general consultation inquiries (e.g. from /kontaktlar page)
    const isGeneralInquiry =
      !isListingRequest &&
      type === "inquiry" &&
      (!rawPropertyId || rawPropertyId === "general" || rawPropertyId === "contact_page");

    if (!isListingRequest && !isGeneralInquiry && (!rawPropertyId || typeof rawPropertyId !== "string")) {
      return NextResponse.json(
        { success: false, error: "property_id is required for listing interactions" },
        { status: 400 }
      );
    }

    const property_id = (isGeneralInquiry || isListingRequest) ? null : rawPropertyId;

    let normalizedPhone: string | null = null;

    // Strict validation for inquiries & listing requests
    if (type === "inquiry" || isListingRequest) {
      const name = String(client_name || "").trim();
      const phone = String(client_phone || "").trim().replace(/[\s\(\)\-]/g, "");

      if (name.length < 2 || name.length > 100) {
        return NextResponse.json(
          { success: false, error: "client_name must be between 2 and 100 characters" },
          { status: 400 }
        );
      }

      if (!phone || !/^\+?\d{9,15}$/.test(phone)) {
        return NextResponse.json(
          { success: false, error: "Aloqa telefon raqami kiritilishi shart (+998901234567)" },
          { status: 400 }
        );
      }

      normalizedPhone = phone.startsWith("+") ? phone : `+${phone}`;

      if (isListingRequest) {
        const locationVal = String(body.location || metadata?.location || "").trim();
        if (!locationVal) {
          return NextResponse.json(
            { success: false, error: "Локация киритилиши шарт" },
            { status: 400 }
          );
        }

        const descVal = String(message || body.description || metadata?.description || "").trim();
        if (!descVal || descVal.length < 3) {
          return NextResponse.json(
            { success: false, error: "Obyekt haqida qisqacha ma’lumot kiritilishi shart" },
            { status: 400 }
          );
        }
      }
    }

    // Server-Side Authentication & Mandatory Telegram Verification for Listing Requests
    let verifiedRegistrationSource: "google" | "telegram" | null = null;
    let verifiedUserId: string | null = null;
    let verifiedCustomerAccountId: string | null = null;
    let verifiedTelegramUserId: number | null = null;
    let verifiedTelegramUsername: string | null = null;
    let verifiedGoogleId: string | null = null;
    let verifiedEmail: string | null = null;

    if (isListingRequest) {
      const tgInitData = body.telegram_init_data || body.initData || metadata?.telegram_init_data;
      if (tgInitData && typeof tgInitData === "string") {
        const tgVal = validateTelegramInitData(tgInitData);
        if (!tgVal.valid || !tgVal.user) {
          return NextResponse.json(
            {
              success: false,
              error: "INVALID_TELEGRAM_SIGNATURE",
              message: "Telegram imzosi noto‘g‘ri yoki soxtalashtirilgan. Haqiqiy Telegram orqali kiring.",
            },
            { status: 401 }
          );
        }
      }

      const ctx = await resolveVerifiedCustomerContext(
        req,
        typeof tgInitData === "string" ? tgInitData : undefined
      );

      if (!ctx) {
        return NextResponse.json(
          {
            success: false,
            error: "TELEGRAM_REGISTRATION_REQUIRED",
            message: "E’lon yuborish uchun avval Telegram botda telefon raqamingizni tasdiqlang.",
          },
          { status: 401 }
        );
      }

      if (ctx.isBlocked) {
        return NextResponse.json(
          {
            success: false,
            error: "ACCOUNT_DISABLED",
            message: "Hisobingiz administrator tomonidan bloklangan.",
          },
          { status: 403 }
        );
      }

      // Google login alone CANNOT bypass Telegram phone registration on listing submissions
      if (!ctx.telegramVerified) {
        return NextResponse.json(
          {
            success: false,
            error: "TELEGRAM_REGISTRATION_REQUIRED",
            message: "E’lon joylashtirish uchun @angrenestate_bot orqali telefon raqamingizni ulashingiz shart.",
          },
          { status: 403 }
        );
      }

      verifiedRegistrationSource = "telegram";
      verifiedUserId = ctx.authUserId;
      verifiedCustomerAccountId = ctx.accountId;
      verifiedTelegramUserId = ctx.telegramUserId || null;
      verifiedTelegramUsername = ctx.telegramUsername || null;
      verifiedEmail = ctx.email || null;
      if (ctx.googleLinked && ctx.authUserId && !ctx.authUserId.startsWith("tg_")) {
        verifiedGoogleId = ctx.authUserId;
      }
    }

    const ipHash = computeIpHash(req);

    // Rate Limiting for general inquiries: Max 5 inquiries per 10 minutes per IP
    if (type === "inquiry") {
      const rateLimitStart = new Date(Date.now() - INQUIRY_RATE_LIMIT_WINDOW_MS).toISOString();
      try {
        const { count: inquiryCount } = await supabaseAdmin
          .from("leads")
          .select("*", { count: "exact", head: true })
          .eq("type", "inquiry")
          .eq("ip_hash", ipHash)
          .gte("created_at", rateLimitStart);

        if (inquiryCount !== null && inquiryCount >= MAX_INQUIRIES_PER_WINDOW) {
          return NextResponse.json(
            {
              success: false,
              error: "RATE_LIMIT_EXCEEDED",
              message: "Too many inquiries submitted. Please try again later.",
            },
            { status: 429, headers: { "Retry-After": "600" } }
          );
        }
      } catch (rateLimitErr) {
        // Continue if rate limit check fails non-critically
      }
    }

    // Deduplication check: recent lead with same (property_id, type, ip_hash) within 60s
    const windowStart = new Date(Date.now() - DEDUP_WINDOW_MS).toISOString();
    try {
      let dedupQuery = supabaseAdmin
        .from("leads")
        .select("id, created_at")
        .eq("type", type)
        .eq("ip_hash", ipHash)
        .gte("created_at", windowStart);

      if (property_id) {
        dedupQuery = dedupQuery.eq("property_id", property_id);
      } else {
        dedupQuery = dedupQuery.is("property_id", null);
      }

      const { data: existingLeads } = await dedupQuery.limit(1);

      if (existingLeads && existingLeads.length > 0) {
        return NextResponse.json(
          {
            success: true,
            duplicate: true,
            message: "Lead recorded recently; deduplicated within 60s window.",
          },
          { status: 200 }
        );
      }
    } catch (dedupErr) {
      // Continue if dedup query fails non-critically
    }

    // Resolve property metadata & assigned realtor
    let propertyTitle = rawTitle;
    let propertySlug = rawSlug;

    if (isListingRequest) {
      const dealType = body.deal_type || metadata?.deal_type || "sale";
      const propType = body.property_type || metadata?.property_type || "apartment";
      const locVal = (body.location || metadata?.location || "").trim();
      const dealLabel = dealType === "rent" || dealType === "ijara" ? "Ijara" : "Sotuv";
      const propTypeMap: Record<string, string> = {
        apartment: "Kvartira",
        kvartira: "Kvartira",
        house: "Hovli / Uy",
        hovli: "Hovli / Uy",
        land: "Yer uchastkasi",
        yer: "Yer uchastkasi",
        commercial: "Tijorat",
        tijorat: "Tijorat",
        new_building: "Yangi qurilish",
        yangi_qurilish: "Yangi qurilish",
        other: "Boshqa",
        boshqa: "Boshqa",
      };
      const propLabel = propTypeMap[propType] || propType;
      propertyTitle = `E’lon berish arizasi: ${dealLabel} — ${propLabel} (${locVal})`;
      propertySlug = "elon-berish-arizasi";
    } else if (isGeneralInquiry) {
      propertyTitle = rawTitle || "Umumiy murojaat (Aloqa sahifasi)";
      propertySlug = rawSlug || "aloqa-sahifasi";
    }
    let realtorId = rawRealtorId;

    if (property_id) {
      try {
        const { data: prop } = await supabaseAdmin
          .from("properties")
          .select("id, title_uz, slug, realtor_id")
          .eq("id", property_id)
          .single();

        if (prop) {
          propertyTitle = propertyTitle || prop.title_uz;
          propertySlug = propertySlug || prop.slug;
          realtorId = realtorId || prop.realtor_id;
        }
      } catch {
        // Non-blocking property lookup
      }
    }

    // Identity fields are taken only from server-verified values; any client-sent
    // copies are dropped so a lead cannot be attributed to someone else.
    const {
      user_id: _clientUserId,
      google_id: _clientGoogleId,
      user_email: _clientEmail,
      telegram_user_id: _clientTgId,
      telegram_username: _clientTgUsername,
      registration_source: _clientRegSource,
      ...clientMetadata
    } = typeof metadata === "object" && metadata !== null ? metadata : ({} as Record<string, any>);

    const leadMetadata = {
      ...clientMetadata,
      registration_source: verifiedRegistrationSource || (type === "telegram" ? "telegram" : "direct"),
      customer_account_id: verifiedCustomerAccountId,
      user_id: verifiedUserId,
      google_id: verifiedGoogleId,
      user_email: verifiedEmail,
      telegram_user_id: verifiedTelegramUserId,
      telegram_username: verifiedTelegramUsername,
      ...(isListingRequest
        ? {
            lead_type: "property_listing_request",
            request_type: "property_listing_request",
            location: (body.location || metadata?.location || "").trim(),
            deal_type: body.deal_type || metadata?.deal_type || "sale",
            property_type: body.property_type || metadata?.property_type || "apartment",
            rooms: body.rooms || metadata?.rooms || undefined,
            area: body.area || metadata?.area || undefined,
            price: body.price || metadata?.price || undefined,
            currency: body.currency || metadata?.currency || "USD",
            description: (message || body.description || metadata?.description || "").trim(),
            preferred_channel: body.preferred_channel || metadata?.preferred_channel || "phone",
          }
        : {}),
    };

    // Insert lead record into Supabase public.leads
    // Note: DB enforces CHECK (type IN ('phone', 'telegram', 'inquiry')). For listing requests, type column is 'inquiry' with metadata.lead_type='property_listing_request'.
    const newLeadRow = {
      property_id,
      realtor_id: realtorId || null,
      type: isListingRequest ? "inquiry" : type,
      status: "new",
      property_title: propertyTitle || null,
      property_slug: propertySlug || null,
      client_name: client_name ? String(client_name).trim().slice(0, 100) : null,
      client_phone: normalizedPhone || (client_phone ? String(client_phone).trim().slice(0, 50) : null),
      message: message ? String(message).trim().slice(0, 1000) : (isListingRequest ? String(body.description || metadata?.description || "").trim().slice(0, 1000) : null),
      notes: null,
      device: typeof device === "string" ? device.slice(0, 50) : "Desktop",
      traffic_source: isListingRequest ? "Listing Request" : (typeof traffic_source === "string" ? traffic_source.slice(0, 50) : "Direct"),
      ip_hash: ipHash,
      metadata: leadMetadata,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const { data: insertedLead, error: insertError } = await supabaseAdmin
      .from("leads")
      .insert([newLeadRow])
      .select("id, created_at, status")
      .single();

    if (insertError) {
      console.error("[Leads API] Insert into public.leads failed:", insertError.message);
      return NextResponse.json(
        {
          success: false,
          error: insertError.message,
          hint: "Ensure public.leads table exists by applying migration supabase/migrations/20260910_leads_system.sql in Supabase SQL Editor",
        },
        { status: 500 }
      );
    }

    // Concurrency-safe atomic increment of properties.contacts_count (only for property leads)
    if (property_id) {
      try {
        await supabaseAdmin.rpc("increment_property_contacts", {
          p_property_id: property_id,
        });
      } catch (rpcErr: any) {
        // Non-blocking counter increment
      }
    }

    // Dispatch real-time Telegram notification to admin bot
    try {
      const applicantPhone = normalizedPhone || String(client_phone || "").trim();
      const sourceLabel = isListingRequest
        ? (verifiedRegistrationSource === "telegram"
            ? "Telegram orqali tasdiqlangan mijoz (E'lon)"
            : (metadata?.submitted_from === "/kontaktlar" ? "Sayt (Aloqa sahifasi - E'lon)" : "Sayt (E'lon berish)"))
        : (isGeneralInquiry ? "Sayt (Aloqa sahifasi)" : "Sayt (Obyekt murojaati)");

      const notificationPayload = {
        client_name: String(client_name || "").trim() || "Ko‘rsatilmagan",
        client_phone: applicantPhone,
        source: sourceLabel,
        property_title: propertyTitle || undefined,
        location: (body.location || metadata?.location || "").trim() || undefined,
        deal_type: body.deal_type || metadata?.deal_type || undefined,
        property_type: body.property_type || metadata?.property_type || undefined,
        rooms: body.rooms || metadata?.rooms || undefined,
        area: body.area || metadata?.area || undefined,
        price: body.price || metadata?.price || undefined,
        currency: body.currency || metadata?.currency || "USD",
        description: (message || body.description || metadata?.description || "").trim() || undefined,
        telegram_username: verifiedTelegramUsername ? String(verifiedTelegramUsername).trim() : null,
        telegram_user_id: verifiedTelegramUserId ? String(verifiedTelegramUserId) : null,
        created_at: newLeadRow.created_at,
      };

      await sendApplicationToAdminTelegram(notificationPayload);
    } catch (notifErr: any) {
      console.warn("[Leads API] Admin Telegram notification failed non-critically:", notifErr?.message || notifErr);
    }

    // Only a server-verified user may have their own profile phone updated.
    const targetUserId = verifiedUserId;
    if (targetUserId && normalizedPhone) {
      try {
        const profileUpdates: any = {
          phone: normalizedPhone,
          updated_at: new Date().toISOString(),
        };
        if (verifiedRegistrationSource) {
          profileUpdates.auth_provider = verifiedRegistrationSource;
        }
        if (verifiedGoogleId) {
          profileUpdates.google_id = verifiedGoogleId;
        }
        if (verifiedTelegramUserId) {
          profileUpdates.telegram_user_id = verifiedTelegramUserId;
        }
        if (verifiedTelegramUsername) {
          profileUpdates.telegram_username = verifiedTelegramUsername;
        }

        await supabaseAdmin
          .from("profiles")
          .update(profileUpdates)
          .eq("id", targetUserId);
      } catch {
        // Non-blocking profile phone update
      }
    }

    return NextResponse.json(
      {
        success: true,
        lead: insertedLead,
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error("[Leads API] Uncaught error:", error);
    return NextResponse.json(
      { success: false, error: error?.message || "Internal server error" },
      { status: 500 }
    );
  }
}
