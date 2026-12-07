/* global document, location, history, URL */
// Reuse the production fixture without mounting the earlier proposal adapters.
const url = new URL(location.href);
url.searchParams.set('production', '1');
if (!url.searchParams.has('scene')) url.searchParams.set('scene', 'table');
if (url.searchParams.get('scene') === 'table') url.searchParams.set('view', 'table');
history.replaceState(null, '', url);
document.documentElement.classList.add('material-preview');
document.documentElement.dataset.materialPreview = url.searchParams.get('variant') === 'current' ? 'current' : 'proposed';
document.documentElement.dataset.resourceLabels = 'details';
await import('./quality-fixture.mjs');
await import('./material-design.tsx');
