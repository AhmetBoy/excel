// Version shown on the login screen and in the footer, read from manifest.json.
const version = chrome.runtime.getManifest().version;
for (const node of document.querySelectorAll('.app-version')) node.textContent = `v${version}`;
