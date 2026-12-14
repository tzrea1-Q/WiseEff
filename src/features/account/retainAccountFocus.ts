// Leave Enter submissions in the current field. A submit button will be disabled
// during the request, so move focus inside the same form before it disappears.
export function retainAccountFocus(form: HTMLFormElement) {
  if (form.querySelector("input:focus")) return;
  form.querySelector<HTMLInputElement>("input:not([disabled])")?.focus({ preventScroll: true });
}
