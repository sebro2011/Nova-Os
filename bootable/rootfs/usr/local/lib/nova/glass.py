"""Glass surfaces for the NOVA desktop. All optical sampling stays inside the app."""
from PyQt5.QtCore import QPointF, QProcess, QRectF, QSize, Qt
from PyQt5.QtDBus import QDBusConnection, QDBusInterface
from PyQt5.QtGui import (QColor, QIcon, QLinearGradient, QPainter, QPainterPath,
                         QPen, QPixmap, QRadialGradient, QRegion)
from PyQt5.QtWidgets import (QApplication, QHBoxLayout, QLabel, QPushButton,
                             QVBoxLayout, QWidget)


def rounded(rect, radius):
    path = QPainterPath()
    path.addRoundedRect(rect, radius, radius)
    return path


def rim(painter, rect, radius, focused=False):
    shine = QLinearGradient(rect.topLeft(), rect.bottomRight())
    for stop, alpha in ((0, 200), (.28, 64), (.68, 28), (1, 138)):
        shine.setColorAt(stop, QColor(230, 249, 255, alpha))
    painter.setPen(QPen(QColor('#9df7ff'), 2.5) if focused else QPen(shine, 1.1))
    painter.setBrush(Qt.NoBrush)
    painter.drawRoundedRect(rect, radius, radius)


class GlassSurface(QWidget):
    """Request compositor blur on Plasma X11 and cache the local optical layer."""

    def __init__(self, window, wallpaper, brand_icon):
        super().__init__(window)
        window.setWindowFlag(Qt.FramelessWindowHint)
        window.setAttribute(Qt.WA_TranslucentBackground)
        frame = QVBoxLayout(window)
        frame.setContentsMargins(0, 0, 0, 0)
        frame.addWidget(self)
        self.art = QPixmap(wallpaper)
        self.scene = QPixmap()
        self.frost = QPixmap()
        self.blur = False
        if QApplication.platformName() == 'xcb':
            compositor = QDBusInterface('org.kde.KWin', '/Compositor', 'org.kde.kwin.Compositing',
                                        QDBusConnection.sessionBus())
            if compositor.isValid() and compositor.property('active'):
                prop = '_KDE_NET_WM_BLUR_BEHIND_REGION'
                self.blur = QProcess.startDetached('/usr/bin/xprop', [
                    '-id', hex(int(window.winId())), '-f', prop, '32c', '-set', prop, '0'])

        self.body = QVBoxLayout(self)
        self.body.setContentsMargins(30, 23, 30, 23)
        self.body.setSpacing(13)
        top = QHBoxLayout()
        top.setSpacing(10)
        logo = QLabel()
        logo.setPixmap(QIcon(brand_icon).pixmap(34, 34))
        top.addWidget(logo)
        self.brand = QLabel()
        self.brand.setObjectName('brand')
        top.addWidget(self.brand)
        top.addStretch()
        self.language = GlassButton(self)
        self.language.setObjectName('language')
        top.addWidget(self.language)
        self.body.addLayout(top)
        self.title = QLabel()
        self.title.setObjectName('title')
        self.body.addWidget(self.title)

    def resizeEvent(self, event):
        # A real X11 shape also keeps the corners clear on non-composited displays.
        outline = rounded(QRectF(self.rect()), 28)
        if QApplication.platformName() == 'xcb':
            self.window().setMask(QRegion(outline.toFillPolygon().toPolygon()))
        self.scene = QPixmap(self.size())
        self.scene.fill(QColor('#142449'))
        if not self.art.isNull():
            source = self.art.scaled(self.size(), Qt.KeepAspectRatioByExpanding, Qt.SmoothTransformation)
            self.scene = source.copy((source.width() - self.width()) // 2,
                                     (source.height() - self.height()) // 2, self.width(), self.height())
        # Downsample once per resize. Hover events never need to blur an entire frame.
        small = self.scene.scaled(self.size() / 9, Qt.IgnoreAspectRatio, Qt.SmoothTransformation)
        self.frost = small.scaled(self.size(), Qt.IgnoreAspectRatio, Qt.SmoothTransformation)

    def paintEvent(self, event):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        bounds = QRectF(self.rect()).adjusted(.6, .6, -.6, -.6)
        p.setClipPath(rounded(bounds, 28))
        p.setOpacity(.48 if self.blur else 1)
        p.drawPixmap(0, 0, self.scene)
        p.setOpacity(1)
        veil = QLinearGradient(0, 0, self.width() * .24, self.height())
        for stop, alpha in ((0, 116), (.42, 138), (1, 222)):
            veil.setColorAt(stop, QColor(4, 11, 38, alpha))
        p.fillRect(self.rect(), veil)
        rim(p, bounds, 28)

    def mousePressEvent(self, event):
        if event.button() == Qt.LeftButton:
            self.window().windowHandle().startSystemMove()
        else:
            super().mousePressEvent(event)


class GlassButton(QPushButton):
    """A frosted lens with a clear curved bevel and a cursor-following reflection."""

    def __init__(self, surface, caption=''):
        super().__init__(surface)
        self.surface = surface
        self.caption = caption
        self.reflection = None
        self.setMouseTracking(True)
        self.setAutoDefault(False)
        self.setCursor(Qt.PointingHandCursor)

    def sizeHint(self):
        size = super().sizeHint()
        if self.caption:
            text = max(self.fontMetrics().horizontalAdvance(t) for t in (self.caption, self.text()))
            return QSize(text + 85, max(78, self.fontMetrics().height() * 2 + 28))
        return QSize(size.width() + 24, max(36 if self.objectName() == 'language' else 42,
                                            self.fontMetrics().height() + 15))

    def mouseMoveEvent(self, event):
        self.reflection = event.localPos()
        self.update()
        super().mouseMoveEvent(event)

    def leaveEvent(self, event):
        self.reflection = None
        self.update()
        super().leaveEvent(event)

    def paintEvent(self, event):
        p = QPainter(self)
        p.setRenderHints(QPainter.Antialiasing | QPainter.SmoothPixmapTransform)
        primary = self.objectName() == 'primary'
        inset = 2.5 if self.isDown() else 1.5
        box = QRectF(self.rect()).adjusted(inset, inset, -inset, -inset)
        radius = 20 if self.caption else box.height() / 2
        p.save()
        # The centre samples softened artwork. Towards the curved edge the
        # displacement increases quadratically and the glass becomes clearer.
        origin = QPointF(self.mapTo(self.surface, self.rect().topLeft()))
        p.setOpacity(.7 if self.underMouse() else .52)
        for depth in range(7):
            face = box.adjusted(depth, depth, -depth, -depth)
            shift = 10 * (1 - depth / 6) ** 2 + (3 if self.isDown() else 0)
            sample = face.translated(origin).adjusted(shift, shift, -shift, -shift)
            p.setClipPath(rounded(face, radius - depth))
            p.drawPixmap(face, self.surface.scene if depth < 3 else self.surface.frost, sample)
        p.setOpacity(1)
        p.setClipPath(rounded(box, radius))
        tint = QLinearGradient(box.topLeft(), box.bottomLeft())
        if primary:
            top, bottom = QColor('#a4fbff'), QColor('#60cbff')
        else:
            top, bottom = QColor(29, 46, 92, 140), QColor(10, 22, 59, 172)
        tint.setColorAt(0, top)
        tint.setColorAt(1, bottom)
        p.fillRect(box, tint)
        if self.underMouse() and self.isEnabled():
            light = QRadialGradient(self.reflection or box.center(), box.width() * .8)
            light.setColorAt(0, QColor(228, 249, 255, 87))
            light.setColorAt(1, QColor(182, 227, 255, 22))
            p.fillRect(box, light)
        if self.isDown():
            p.fillRect(box, QColor(6, 12, 30, 44))
        p.restore()
        rim(p, box, radius, self.hasFocus())
        if not self.isEnabled():
            p.setOpacity(.55)
        p.setPen(QColor('#071933') if primary else Qt.white)
        font = self.font()
        if self.caption:
            cx = 16
            self.icon().paint(p, cx, self.height() // 2 - 20, 40, 40)
            line = p.fontMetrics().height()
            label = self.rect().adjusted(cx + 51, 0, -8, 0)
            label.setHeight(line)
            label.moveTop(self.height() // 2 - line)
            p.drawText(label, Qt.AlignVCenter, self.text())
            font.setBold(False)
            font.setPixelSize(13)
            p.setFont(font)
            p.setPen(QColor('#d3e5ff'))
            p.drawText(label.translated(0, line), Qt.AlignVCenter, self.caption)
        else:
            p.drawText(self.rect(), Qt.AlignCenter, self.text())
