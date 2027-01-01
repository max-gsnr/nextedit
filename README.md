# NextEdit

NextEdit is a browser-based TypeScript editor that predicts the follow-up edits a refactor needs. Try one of the five scenarios, make the edit described above the editor, or use **Try first edit**.

- **Tab** jumps to the active ghost diff. Press **Tab** there to accept it and jump to the next hunk.
- **Shift+Tab** cycles through predictions without applying them.
- **Escape** dismisses the active prediction. Without predictions, **Tab** and **Shift+Tab** indent and outdent. To move focus out of the editor, toggle tab navigation with **Ctrl+M** (**Option+Shift+M** on macOS), then press **Tab**.
- **Reset** restores the current scenario.

The default AST engine runs entirely in the browser. It compares the current document with a stable baseline, checks syntax, and uses local TypeScript types and bindings to find related code. Generated defaults and switch placeholders are starting points to review before accepting.

Optional **LLM** mode sends the current file, its baseline, and recent edit summaries to an OpenAI-compatible endpoint. Use an HTTPS or local development endpoint that allows browser requests (CORS). Connection settings exist only in the current page. AST results appear immediately and remain available if the model request fails.

## Develop locally

Requires Node.js 20.19+ or 22.12+.

```sh
npm ci
npm run dev
npm run check
```

`npm run check` runs TypeScript, Vitest, and the production build. Vite writes the static site to `dist/`.
