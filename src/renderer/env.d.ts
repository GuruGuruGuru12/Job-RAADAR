//! Tipado de `window.api` que expone el preload.

import type { AppApi } from '../shared/api.ts';

declare global {
  interface Window {
    api: AppApi;
  }
}

export {};
