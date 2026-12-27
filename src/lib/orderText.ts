/** Client-safe: first words of the reply sent once an order or lead is registered. /inbox uses it to flag orders. */
export const ORDER_REGISTERED_PREFIX = "✅ تم تسجيل طلبك";

export function isRegisteredOrderText(text: string | undefined): boolean {
  return Boolean(text?.startsWith(ORDER_REGISTERED_PREFIX));
}
