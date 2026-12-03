// SPDX-License-Identifier: MIT OR Apache-2.0
// The website's roadmap page: static project cards, plus the monthly goal in the funding banner
// (supporters.js), the shared navigation and visit counts.

import { startAnalytics } from '../../src/editor/analytics.js';
import { installMobileNav } from '../nav.js';
import { loadSupporters, renderGoal } from '../supporters.js';

startAnalytics();
installMobileNav();

loadSupporters().then((data) => {
  if (data?.goal) renderGoal(document.getElementById('goal'), data.goal);
});
