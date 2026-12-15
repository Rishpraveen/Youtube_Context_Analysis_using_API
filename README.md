# Ask This Video for YouTube

A Chrome and Edge extension that adds a side panel to YouTube for asking questions about a video, with a local model or your own API key.

- **Ask:** questions and summaries based on the transcript, with clickable timestamps
- **Insights:** comment sentiment, common themes, and the video's tone over time
- **Trust check:** the type of video, what speakers say about their qualifications, warning signs, and claims to check
- **Transcript:** search, copy, and save
- **Download:** video or MP3 through yt-dlp (optional)

Works with Ollama, LM Studio and other OpenAI-compatible servers, Gemini, OpenAI, and Hugging Face.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
3. Select **Load unpacked** and choose this folder.
4. Open a YouTube video, select **Ask** next to Subscribe, and choose a model.

## Downloads (optional)

Needs Python 3.10+, Node.js or Deno, and ffmpeg for full quality and MP3.

```bash
cd helper
python install.py             # downloads
python install.py --whisper   # also transcribe videos without captions
python install.py --remove    # uninstall
```

Run the install command again to update yt-dlp. Download only videos you have the right to keep.

## Privacy

Local models keep everything on your computer. API providers receive your question with the transcript or comments it needs. API keys are stored unencrypted in your browser profile.

## Limits

- It reads YouTube's page, so a redesign can break it.
- Shorts must be opened in the standard player to read their captions.
- The trust check shows evidence, not a verdict. Its ratings are the model's opinion and can be wrong.
- The quick sentiment estimate uses a word list and misses sarcasm.

## Development

Plain JavaScript with no build step. Run the tests with `npm test`.

[Contributing](Contributing.md) · [MIT License](LICENSE)
