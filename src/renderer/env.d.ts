import type { AndwApi } from '../shared/ipc';

declare global {
  interface Window {
    andw: AndwApi;
  }
}
export {};
