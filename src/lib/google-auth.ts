import {
  GoogleSignin,
  isErrorWithCode,
  isSuccessResponse,
  statusCodes,
} from '@react-native-google-signin/google-signin';

// Thin wrapper over the native Google Sign-In SDK, so the auth store only deals
// with "an id token, or the user cancelled". Native-only: needs a dev build,
// not Expo Go (see docs/SETUP.md).

export type GoogleAccount = { idToken: string; givenName: string; familyName: string };

/** Show the account picker. Resolves null if the user cancels; throws on failure. */
export async function pickGoogleAccount(): Promise<GoogleAccount | null> {
  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const response = await GoogleSignin.signIn();
    // User dismissed the account picker.
    if (!isSuccessResponse(response)) return null;

    const { idToken, user } = response.data;
    if (!idToken) throw new Error('missing_id_token');
    return { idToken, givenName: user.givenName ?? '', familyName: user.familyName ?? '' };
  } catch (err) {
    if (isErrorWithCode(err) && err.code === statusCodes.SIGN_IN_CANCELLED) return null;
    throw err;
  }
}

export function isPlayServicesMissing(err: unknown): boolean {
  return isErrorWithCode(err) && err.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE;
}

/**
 * Drop the native Google session (and, with `revoke`, the app's grant). Best
 * effort — the Supabase session is what actually matters, so failures here are
 * ignored.
 */
export async function googleSignOut({ revoke = false }: { revoke?: boolean } = {}): Promise<void> {
  try {
    if (revoke) await GoogleSignin.revokeAccess();
    await GoogleSignin.signOut();
  } catch {
    // Ignore.
  }
}
