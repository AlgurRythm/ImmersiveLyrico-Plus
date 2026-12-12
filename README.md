<p align="center">
  <img src="Data/web/logo.jpeg" alt="ImmersiveLyrico+ Logo" width="180">
</p>

# ImmersiveLyrico+

**ImmersiveLyrico+** is a free, open-source music and lyrics companion that displays synchronized lyrics while your music plays. It brings your currently playing music, lyrics, album artwork, playlists and music videos together in one customizable browser-based interface.

Unlike a website hosted on an external service, ImmersiveLyrico+ uses **your own computer to host the website locally**. When you launch the app, it starts a small local server on your computer and serves the player website to your browser. Your browser connects to that local server through the link shown in the Command Prompt window.

This means you run the app on your own machine; the computer hosting it needs to stay on and the launcher window needs to remain open while you use it. You do not need to upload the app to a public website or rent a separate web server.

## Features

### Now Playing
- Displays the currently playing song's title, artist, album artwork and playback timeline.
- Control playback directly from the page with play, pause and seek.
- Album artwork and the player background can follow the currently playing song.
- Play music videos behind the player for a more visual listening experience.

### Synchronized Lyrics
- Displays synchronized lyrics line by line or word by word, depending on the available lyrics.
- Choose from several lyric animation styles, with an optional glow effect.
- Manually scroll through lyrics without losing your place; use the **Sync** button to jump back to the currently active line.
- Click a lyric line to seek to that point in the song, or disable lyric-line seeking.
- Silence indicator with a ♪ note and bar during quiet parts; customize its size, colour and length.
- Import and export `.lrc` lyric files, and save lyrics you find for later use.

### Playlists and YouTube Music
- Paste a YouTube or YouTube Music playlist link and select which songs to display.
- Open a playlist side panel from the playlist button beside the menu.
- Use the embedded player controls for play, pause, next, previous, volume and automatic playback of the next song.
- If a song cannot play in the embedded player, an audio fallback may be used.
- Sign in to YouTube Music, see the signed-in account in the corner and log out when needed.

### Customization and Settings
- Customize colours, themes, fonts and album artwork size.
- Adjust the layout, including responsive rules for different screen shapes.
- Configure synchronization speed from 0.5 to 30 seconds.
- See a bar indicating the time until the next playback-position read.
- Use animated panels and menus throughout the interface.

### Built-in Tools
- Open the **?** panel for app information, the console, lyric import and export, and video and artwork search.
- Use the three-dot menu to access the remaining options.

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
- **Linux:** Partial support; still being tested and improved.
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
