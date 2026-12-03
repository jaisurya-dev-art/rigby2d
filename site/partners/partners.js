// SPDX-License-Identifier: MIT OR Apache-2.0
// The website's page for partners: mostly static, plus the code contributors (supporters.js), the
// shared navigation and visit counts.

import { startAnalytics } from '../../src/editor/analytics.js';
import { installMobileNav } from '../nav.js';
import { loadSupporters, renderContributors } from '../supporters.js';

startAnalytics();
installMobileNav();

loadSupporters().then((data) => renderContributors(document.getElementById('pt-contributors'), data));
