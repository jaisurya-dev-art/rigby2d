// SPDX-License-Identifier: MIT OR Apache-2.0
// The site header's menus, its menu button on small screens and the countdown bar above it
// (chrome.js has the code, shared with the generated pages).

import { installCountdown, installNav } from './chrome.js';

export function installMobileNav() {
  installNav();
  installCountdown();
}
