/**
 * Browser-safe profile feature shapes.
 *
 * The native-ui onboarding document runs in the browser bundle, which must not pull in Host modules
 * (`@deepseek-ai/dsh-app-boot`, `@deepseek-ai/dsh-official-bundles`, and through them
 * `@deepseek-ai/cordis-plugin-loader`, whose `new Function` violates the document's CSP). Keeping these
 * pure shapes in a leaf module lets browser code read `DEFAULT_FEATURES` without dragging the Host world
 * across the process boundary; `profiles.ts` re-exports them so it stays their single conceptual home for
 * Host consumers.
 */
import { DEFAULT_OFFLINE_PLUGINS } from './offline-plugins.ts'

/** Legacy shell shape, now projected from the standard Profile bundle selection. */
export interface Features { remoteControl: boolean; market: boolean; dshMarket?: boolean; officialMarket?: boolean; /** Bundled plugins the Profile enables; absent means every one of them is off. */
  offlinePlugins?: string[] }
export interface OnboardingChoices { features: Features; computerUse: boolean }
/** SystemYuan defaults: the three bundled capabilities are always on; optional switches stay off. */
export const DEFAULT_FEATURES: Readonly<Features> = { remoteControl: false, market: false, offlinePlugins: [...DEFAULT_OFFLINE_PLUGINS] }
