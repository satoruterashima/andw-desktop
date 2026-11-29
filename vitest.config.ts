import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.{ts,tsx}'],
    environment: 'node',
    // print-doc.css is imported with ?inline (it is embedded in the exported HTML): process it so the tests see the real stylesheet.
    css: { include: [/print-doc\.css/] },
  },
});
