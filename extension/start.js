// Minimal bootstrap: the compiled Flick bundle exposes `main`, which installs
// the observer and performs the first scan. All other logic lives in Flick.
if (!window.__flickGitHubHighlightBooted) {
  window.__flickGitHubHighlightBooted = true;
  FlickGitHubHighlight.main();
}
