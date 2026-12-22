<p align="center">
  <img src="Data/web/logo.jpeg" alt="ImmersiveLyrico+ Logo" width="180">
</p>

# ImmersiveLyrico+

**ImmersiveLyrico+** is a free, open-source music and lyrics companion that displays synchronized lyrics while your music plays. It brings your currently playing music, lyrics, album artwork, playlists and music videos together in one customizable browser-based interface.

Unlike a website hosted on an external service, ImmersiveLyrico+ uses **your own computer to host the website locally**. When you launch the app, it starts a small local server on your computer and serves the player website to your browser. Your browser connects to that local server through the link shown in the Command Prompt window.

This means you run the app on your own machine; the computer hosting it needs to stay on and the launcher window needs to remain open while you use it. You do not need to upload the app to a public website or rent a separate web server.

## Features

### Now Playing
- Shows the currently playing song's title, artist, album artwork and playback timeline.
- Control playback from the page with play, pause and seek.
- Album artwork and the player background can follow the song that is playing.
- Show a music video as the album picture, or behind the player.
- Spinning vinyl option for the album picture.
- Choose which app to follow: Auto, Spotify, YouTube, or YouTube Music.

### Synchronized Lyrics
- Shows lyrics line by line, or word by word when the source provides word timing, with each word coloured as it is sung.
- Choose from several lyric styles, with an optional glow on the current line.
- SmoothLight highlight that adds a glow to words as they are drawn.
- Scroll the lyrics by hand, then use the **Sync** button to jump back to the line being sung.
- Click a lyric line to seek to that point in the song (can be turned off).
- Silence indicator with a ♪ note and bar during quiet parts, with its own size, colour and length settings.
- Search several lyric sources in your chosen order, with optional retries and a **Guarantee** mode that keeps searching for a while.
- Prefer word-for-word lyrics when they are available.
- Search again for the current song, or run a lyric test against one source or all of them.
- Import and export `.lrc` lyric files, and save each found lyric to `Data/lyric` as a `.lrc` file with a history entry.

### Music Videos
- Finds videos on YouTube and YouTube Music that match the song's length, picked automatically or chosen by you.
- Adjust video quality, size, length tolerance and captions.
- Forget saved video choices at any time.

### Playlists and YouTube Music
- Paste a YouTube or YouTube Music playlist link and tick which playlists appear in the menu.
- A playlist side panel with an embedded player: play, pause, previous, next, volume, and automatic next-song playback.
- If a song cannot play in the embedded player, its audio is played through the bridge instead.
- Sign in to YouTube Music from the app, see the signed-in account in the top corner, and log out or switch accounts when needed.

### Customization and Settings
- Themes (Mocha, Light, Black), custom accent and background colours, and separate lyric and current-line colours.
- Choose interface, lyric, and title and artist fonts, including fonts you import.
- Adjust lyric size, current-line size, line gap, blur, and where the lyrics and current line sit.
- Album column width and album art size.
- Synchronization every 0.5 to 30 seconds, with an optional bar showing the time until the next read.
- Export your display settings as a file, import them back, or reset them.
- Each setting has a live example beside it.

### Built-in Tools
- Open the **?** panel for app information, the console, lyric import and export, and video and artwork search.
- Use the three-dot menu for lyric poster, refresh, search, edit layout, offset, and the remaining options.

### Lyric Poster
- A full-screen poster view that shows word-timed lyrics with large, animated text.
- Settings for long words, big lines, repeated lines, and colour contrast.
- Works only for songs with word-by-word lyrics.

## Installation (Windows)

1. Open the [latest release](https://github.com/AlgurRythm/ImmersiveLyrico-/releases/latest).
2. Download the ZIP file attached to the latest release.
3. Extract or unzip the downloaded file into a folder on your computer.
4. Open the extracted folder.
5. Double-click **`start.bat`** to launch ImmersiveLyrico+.
6. Wait for the Command Prompt window to start the local server and display the website link.
7. Open the link shown in the Command Prompt in your browser.

That's it! The ImmersiveLyrico+ player should now open in your browser.

**Important:** Keep the Command Prompt window open while using the app. It runs the local server that hosts the website on your computer. Closing that window stops the server and the website will no longer be available until you launch it again.

## Compatibility

- **Windows:** Supported platform. Use `start.bat` to launch the app.
- **Linux:** Partial support; still being tested and improved. Playback reading uses MPRIS.
- **macOS:** Not currently supported.
- **Android:** Not currently supported.
- **iOS:** Not currently supported.

**Windows is currently the supported platform.** Other platforms may require changes before they can run the app reliably.

## Open Source and Contributions

ImmersiveLyrico+ is open source and released under the **MIT License**. You're welcome to explore the source code, learn from it, reconfigure it, modify it or recode parts of it to suit your needs.

Feel free to make your own changes and improvements. The main requirement is to **keep the MIT License and its copyright and permission notice** with copies or substantial portions of the software, as required by the license.

### Want to help with Linux support?

Contributions are welcome! If you know Linux development or want to help make ImmersiveLyrico+ work better on Linux, you're welcome to help test it, identify compatibility issues, improve the launcher or adapt platform-specific code.

You can contribute improvements, report problems or suggest changes through the repository. Help with Linux support would be especially appreciated.

See the [MIT License](LICENSE) for the full license terms.

---

**ImmersiveLyrico+** — your music, your lyrics, your computer hosting your player.
