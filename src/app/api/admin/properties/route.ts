import { NextRequest, NextResponse } from "next/server";
import { getAdminProperties, createProperty } from "@/lib/properties";
import { getAdminSessionServer, verifyAdminSessionToken } from "@/lib/admin-auth";
import { PropertyStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

async function verifyAuth(request: NextRequest) {
  const session = await getAdminSessionServer();
  if (session) return session;

  const authHeader = request.headers.get("authorization") || request.headers.get("Authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    const verified = verifyAdminSessionToken(token);
    if (verified.valid && verified.session) {
      return verified.session;
    }
  }

  return null;
}

export async function GET(request: NextRequest) {
  try {
    const session = await verifyAuth(request);
    if (!session) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") as PropertyStatus | "all" | null;

    const properties = await getAdminProperties(status || "all");

    return NextResponse.json({
      success: true,
      count: properties.length,
      properties: searchParams.get("view")==="dashboard" ? properties.map(p=>({
        id:p.id, title_uz:p.title_uz, title_ru:p.title_ru, transaction_type:p.transaction_type,
        status:p.status, address_uz:p.address_uz, address_ru:p.address_ru, area_sqm:p.area_sqm,
        district_name_uz:p.district_name_uz, district_name_ru:p.district_name_ru,
        price_usd:p.price_usd, price_uzs:p.price_uzs, views_count:p.views_count,
        favorites_count:p.favorites_count, created_at:p.created_at, updated_at:p.updated_at,
        images:p.images.slice(0,1),
      })) : properties,
    });
  } catch (error) {
    console.error("Error in /api/admin/properties GET:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await verifyAuth(request);
    if (!session) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    if (!body) {
      return NextResponse.json({ success: false, error: "Missing body" }, { status: 400 });
    }

    const created = await createProperty(body);

    return NextResponse.json(
      {
        success: true,
        property: created,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Error in /api/admin/properties POST:", error);
    return NextResponse.json({ success: false, error: "Failed to create property" }, { status: 500 });
  }
}
