#!/usr/bin/env node
'use strict';

// Verify the real GitHub Pages build before publishing changes to its file set.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const output = path.join(root, '_site');
const directories = ['ko', 'vi', 'blog', 'css', 'js', 'images'];
const files = [
  'CNAME', 'robots.txt', 'sitemap.xml',
  'team/index.html', 'team/app.js', 'team/social.js', 'team/app.css', 'team/mobile.css',
  'team/manifest.webmanifest', 'team/app-icon-180.png', 'team/app-icon-512.png', 'team/app-icon-maskable-512.png',
  'team/mark-v2.ico', 'team/mark-v2-32.png', 'team/mark-v2-48.png',
  'team/mark-v2-192.png', 'team/mark-v2-512.png',
  'team/mark-v2-touch-180.png', 'team/mark-v2-maskable-512.png',
  'team/message-actions.js', 'team/message-actions.css',
  'team/thread-feed.js', 'team/thread-feed.css',
  'team/fonts/PretendardVariable.woff2', 'team/fonts/OFL.txt',
  'team/conversation-tabs.css', 'team/conversation-tabs.js', 'team/formatting.js', 'team/rich-message-text.js',
  'team/drafts.js', 'team/sidebar-width.js',
  'team/channel-work.css', 'team/channel-work.js', 'team/voice-clips.js',
  'team/sharing.css', 'team/sharing.js', 'team/delivery.js',
  'team/lifecycle.js', 'team/work-items.css', 'team/work-items.js', 'team/workflows.js',
  'team/workspace-tree.css', 'team/workspace-tree.js', 'team/navigation-admin.js',
  'team/video-clips.js', 'team/video-clips.css', 'team/reaction-library.css', 'team/governance.js',
  'team/personal-workspace.js', 'team/advanced-search.js', 'team/team-directory.js', 'team/team-directory.css',
  'team/push-notifications.js', 'team/notification-worker.js',
  'team/file-preview.js', 'team/file-thumbnails.js', 'team/pdf-preview.js',
  'team/vendor/pdfjs-6.5.438/pdf.min.js', 'team/vendor/pdfjs-6.5.438/pdf.worker.min.js',
  'team/vendor/pdfjs-6.5.438/cmaps-fonts.json', 'team/vendor/pdfjs-6.5.438/LICENSE.txt',
  'team/vendor/pdfjs-6.5.438/jbig2_nowasm_fallback.js', 'team/vendor/pdfjs-6.5.438/openjpeg_nowasm_fallback.js',
  'favicon.ico', 'favicon.png', 'apple-touch-icon.png'
];
function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    assert(!entry.isSymbolicLink(), `Unexpected symbolic link: ${file}`);
    return entry.isDirectory() ? walk(file) : [file];
  });
}
for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.html')) files.push(entry.name);
}
for (const directory of directories) {
  files.push(...walk(path.join(root, directory)).map(file => path.relative(root, file)));
}
const expected = [...new Set(files)].sort();
const actual = walk(output).map(file => path.relative(output, file)).sort();
assert.deepEqual(actual, expected, 'Published files must match the public allowlist exactly');
for (const file of expected) {
  assert(fs.readFileSync(path.join(root, file)).equals(fs.readFileSync(path.join(output, file))),
    `Public file was changed by the publishing build: ${file}`);
}
console.log(`Verified ${expected.length} byte-identical public files, including ${expected.filter(f => f.endsWith('.html')).length} HTML pages; no source files published.`);
