// Plasma runs the layout only on first setup or an explicit desktop reset.
loadTemplate("org.kde.plasma.desktop.defaultPanel");
var screens = desktopsForActivity(currentActivity());
for (var i = 0; i < screens.length; ++i) {
    screens[i].wallpaperPlugin = "org.kde.image";
    screens[i].currentConfigGroup = ["Wallpaper", "org.kde.image", "General"];
    screens[i].writeConfig("Image", "file:///usr/share/wallpapers/NovaHorizon/contents/images/3840x2160.png");
}

// Keep Plasma's stock tray, launcher, shortcuts and task manager.
var dock = panels()[0];
if (dock && dock.formFactor === "horizontal") {
    var width = screenGeometry(dock.screen).width;
    var length = Math.min(width, Math.max(780, Math.round(width * 0.78)));
    dock.alignment = "center";
    dock.minimumLength = length;
    dock.maximumLength = length;
    dock.length = length;
    dock.height = Math.round(gridUnit * 3);
    var views = new ConfigFile("plasmashellrc", "PlasmaViews");
    var config = new ConfigFile(views, "Panel " + dock.id);
    config.writeEntry("floating", 1);
}
