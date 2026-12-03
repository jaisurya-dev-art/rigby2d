// SPDX-License-Identifier: MIT OR Apache-2.0
// The website's roadmap page (the road to 1.0): static, plus the shared navigation and visit counts.

import { startAnalytics } from '../../src/editor/analytics.js';
import { installMobileNav } from '../nav.js';

startAnalytics();
installMobileNav();
