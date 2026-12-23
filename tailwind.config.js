import shsTokensPreset from '@superhypersource/tokens/tailwind.preset.js';

/** @type {import('tailwindcss').Config} */
export default {
  presets: [shsTokensPreset],
  darkMode: 'class',
  content: ['./site/index.html', './src/studio-ui.html'],
};
