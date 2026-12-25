/**
 * "Change account": the next Google sign-in asks which account. Without it a browser with one
 * Google session goes straight back into the account the person has just left.
 */
const KEY = 'soty.auth.choose-account.v1';

export function askForAccountChoice(): void {
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // Without storage the sign-in is the ordinary one.
  }
}

/** Reads the request once; the sign-in after this one is ordinary again. */
export function takeAccountChoice(): boolean {
  try {
    const asked = sessionStorage.getItem(KEY) === '1';
    sessionStorage.removeItem(KEY);
    return asked;
  } catch {
    return false;
  }
}

export function withAccountChoice(authorizationUrl: string): string {
  const url = new URL(authorizationUrl);
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}
