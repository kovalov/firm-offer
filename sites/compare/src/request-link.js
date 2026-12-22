// The request in the address of the page, such as /?product=Echo+Mini&city=Kyiv, and the request
// of the "Try it in 60 seconds" button. Both only fill the form. The address never sends a
// request: the buyer clicks "Find firm offers".

export const QUICK_REQUEST = { product: "Sonar SX-200", city: "Kyiv" };

/**
 * Fill the fields that the address names. A city that the form does not have changes nothing.
 */
export function fillFromAddress(form, search) {
  const params = new URLSearchParams(search);
  const { product, city } = form.elements;
  const name = (params.get("product") ?? "").trim().slice(0, product.maxLength);
  if (name) product.value = name;
  const wanted = params.get("city");
  if ([...city.options].some((option) => option.value === wanted)) city.value = wanted;
}

/**
 * Fill the form with the demo request. Old limits go away, because they can hide the result.
 */
export function fillQuickRequest(form) {
  form.reset();
  form.elements.product.value = QUICK_REQUEST.product;
  form.elements.city.value = QUICK_REQUEST.city;
}

/**
 * Let the buyer choose no day before today. With such a day every offer comes too late.
 */
export function limitDeadline(form, now = new Date()) {
  const pad = (number) => String(number).padStart(2, "0");
  form.elements.deadline.min = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
