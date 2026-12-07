import { redirect } from "next/navigation";

/** The payments page moved to «Монетизация → Чек» (one place for applications, receipts and refunds). */
export default function AdminPaymentsRedirect() {
  redirect("/admin/monetizatsiya/chek");
}
