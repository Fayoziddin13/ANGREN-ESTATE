import { supabaseAdmin } from "@/lib/supabaseServer";
import { isMissingSchemaError } from "./db";
import { MonetizationError } from "./errors";

/** Run database-enforced 14-day anti-fake price drop validation before committing a drop. */
export async function validatePriceDrop(propertyId: string, newPrice: number, currency?: string | null) {
  const { data, error } = await supabaseAdmin.rpc("mon_validate_price_drop", {
    p_property_id: propertyId,
    p_new_price: newPrice,
    p_currency: currency ?? null,
  });
  if (error) {
    if (isMissingSchemaError(error)) {
      throw new MonetizationError("phase2_required");
    }
    throw new MonetizationError("internal", error.message);
  }
  const result = data as { ok?: boolean; code?: string } | null;
  if (!result?.ok) {
    throw new MonetizationError(result?.code || "PRICE_NOT_LOWER");
  }
  return result;
}
