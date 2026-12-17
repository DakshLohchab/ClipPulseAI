# ClipPulseAI video publishing

## Creator workflow

1. Paste a public YouTube URL for analysis. For a single video, you can select the matching original on the dashboard before submitting. Use the review queue for the first test.
2. In Studio, use **Load MP4** or **Import MP4 from Drive → Use as source**. Attach the full original with the same timeline as the link. A link alone supports analysis and preview. A duration check catches short files but cannot identify a different recording of the same length.
3. Check the selected cuts and framing, then render a local preview. Leave the tab open. Source attachments and active upload sessions live in memory. Reloading requires reattaching the file. Project metadata does not contain video bytes.
4. Connect the intended YouTube channel, check the title and visibility, and test with **Private**. Confirm processing in YouTube Studio. The existing metadata defaults to not made for kids. Use YouTube Studio for content that requires another audience setting. A sandbox record never sends video. Use **Upload whole file** only for an already finished video.
5. Scheduling sends the video now with private visibility and a future publish time. YouTube makes the video public at that time. Use YouTube Studio to change a scheduled upload. Avoid uploading it again.

For your own older videos, use [YouTube Studio's download option](https://support.google.com/youtube/answer/56100) if available. Prefer your original master for quality. Only upload media you have permission to publish, including any audio.

## Deployment checklist

- Use Node 24 with FFmpeg available on PATH. The current package manifest has a Vite and esbuild peer version conflict with npm. The tested npm install command is `npm install --legacy-peer-deps --package-lock=false`. Keep the existing Bun lockfile if using Bun.
- Run `npm run lint`, `node --import tsx --test src/utils/*.test.ts`, and `npm run build`. Start the Express server with NODE_ENV set to production using `npm start`. The static build alone cannot handle API calls.
- Configure the Gemini key, Firebase sign-in and authorized domains for the deployment. Enable YouTube Data API v3 and the Drive API in the Google project used by the sign-in flow. Verify the channel and upload permission with a real test account.
- Keep the API and frontend on the same HTTPS origin. Forward X-Google-Access-Token, X-Upload-Session-Url, X-Upload-Range and X-Video-Mime-Type. Redact these headers and session URLs from logs. The server now relays the video upload to Google. Account for bandwidth, protect the endpoints, and rate-limit before scaling.
- The browser sends 4 MiB binary chunks to the upload relay. A conversion request still carries the rendered WebM in one request. A failed conversion may leave a WebM instead of an MP4. Check the output type and deployment limits.
- A 308 response advances by the confirmed bytes. After a transient error the client queries the existing session before sending more bytes. If retries are exhausted, check Studio before manually retrying. Recovery across reloads is not implemented.

## Next improvements

1. Store an owner-scoped Drive file ID and revision with each project. On reopen, validate access and revision, then offer to reconnect the source. Do not persist bearer tokens or browser blob URLs in project records.
2. For jobs that must continue after a tab closes, use private object storage, a durable job queue and an FFmpeg worker. Start at 1080 × 1920 when the original supports it. Keep a preview approval step. Save the upload session securely and enforce one publish job per approved render and destination.
3. Fetch processing status and actual visibility for the recorded YouTube ID. Display uploaded, processing, scheduled, published and rejected separately. Expire temporary media and provide a delete action.

## References

- [Gemini video inputs](https://ai.google.dev/gemini-api/docs/video-understanding)
- [YouTube API developer policies](https://developers.google.com/youtube/terms/developer-policies)
- [YouTube resumable upload protocol](https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol)
- [YouTube video status fields](https://developers.google.com/youtube/v3/docs/videos)
