/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set by vite.config.ts: true in the beta's build and nowhere else. */
  readonly VITE_SIDE_PANEL?: boolean;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  readonly VITE_SITE_URL?: string;
  readonly VITE_TEAM_DIRECT_ADD_MODE?: string;
  /** next:quick only: what the next badge names instead of the release identity. */
  readonly VITE_NEXT_BUILD_LABEL?: string;
  readonly VITE_GOOGLE_PICKER_API_KEY?: string;
  readonly VITE_GOOGLE_PROJECT_NUMBER?: string;
  readonly VITE_TEAM_SELECTION_MODE?: string;
  readonly VITE_ADMIN_EMAIL?: string;
  readonly VITE_PRODUCT_OPERATOR?: string;
  readonly VITE_LEGAL_CONTACT_EMAIL?: string;
  readonly VITE_AGENT_URL?: string;
  readonly VITE_ANALYTICS_ENABLED?: string;
  readonly VITE_LOCAL_DEV_AUTH?: string;
  /** Development only: answer the data layer from memory (see dev/mock-supabase.ts). */
  readonly VITE_MOCK_DATA?: string;
  readonly VITE_APP_ENVIRONMENT?: string;
  /** `on` shows the header's update button (098) in this build; unset leaves the notices. */
  readonly VITE_UPDATE_BUTTON?: string;
  /** `on` shows the release's news once after an update, and in the account menu. */
  readonly VITE_WHATS_NEW?: string;
  /** `on` puts the landing editor (097) in this build; unset leaves it out entirely. */
  readonly VITE_LANDING_EDITOR?: string;
  /** `on` lets a file of an R2 space have a public address (`/s/…`); the beta's build is `on`. */
  readonly VITE_PUBLIC_FILE_LINKS?: string;
  /** Paddle's public client-side token (099): `test_…` or `live_…`. */
  readonly VITE_PADDLE_CLIENT_TOKEN?: string;
  readonly VITE_WEB_REVISION?: string;
  readonly VITE_WEB_BUILD_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
