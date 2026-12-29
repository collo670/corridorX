Run: python -m http.server 8000 (in this folder), then open http://localhost:8000
Phone install and GPS need HTTPS: upload the folder to a static HTTPS host.

Tailwind CSS is bundled locally in vendor/tailwindcss.js. The app shell should be served via
localhost or HTTPS; file:// and other unsupported origins cannot register the service worker.
