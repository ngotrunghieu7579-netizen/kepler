// Loaded into the app under test, before its own code (see quiet-windows.ts).
const { app } = require("electron");

// A window nobody can see must still draw and run its timers.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

app.on("browser-window-created", (_event, win) => {
  win.setSkipTaskbar(true);
  // Transparent where it is: moved off screen, Windows gives it a slightly different size.
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.focus = () => {};
  win.show = () => {
    win.showInactive();
  };
});
