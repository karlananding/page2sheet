# Page2Sheet showcase (page2sheet.gunukim.com)

Static Next.js + TypeScript + Tailwind CSS page that presents Page2Sheet and streams the narrated demo video. It shares the warm-white / amber design system of gunukim.com.

```bash
npm install
npm run dev     # http://localhost:3000
npm run build   # static production build
```

- `app/page.tsx`: hero with the demo video, problem and HITL callout, 4-step workflow, footer and disclaimer.
- `public/videos/page2sheet-demo.mp4`: copy of `../Page2Sheet-demo-final.mp4`, remuxed with `-movflags +faststart` (no re-encode) so playback starts before the whole file downloads.
- `public/videos/page2sheet-demo-poster.jpg`: poster frame (also the Open Graph image).

To replace the video after a new render:

```bash
ffmpeg -i ../Page2Sheet-demo-final.mp4 -c copy -movflags +faststart public/videos/page2sheet-demo.mp4
```

Deploy on Vercel with this `web/` folder as the project root, then point the `page2sheet.gunukim.com` domain at it.
