/**
 * Input controls - keyboard and mouse
 */
class InputControls {
    constructor(renderer) {
        this.renderer = renderer;
        this.camera = renderer.camera;
        
        // Mouse controls
        this.mouse = { x: 0, y: 0, down: false };
        const { x, y, z } = this.camera.position;
        this.cameraRotation = { x: Math.atan2(y, Math.hypot(x, z)), y: Math.atan2(x, z) };
        this.cameraDistance = Math.hypot(x, y, z);
        // Where the camera looks at. Panning moves this target along the ground plane.
        this.cameraTarget = { x: 0, y: 0, z: 0 };
        // Distance at the start of a Safari GestureEvent pinch (scale is relative to it).
        this.gestureStartDistance = null;
        
        // Setup listeners
        this.setupKeyboardListener();
        this.setupMouseListener();
    }
    
    /**
     * Setup keyboard event listener
     */
    setupKeyboardListener() {
        // Kept as named handlers so dispose() can remove them again.
        this.onKeyDownListener = (e) => this.onKeyDown(e);
        document.addEventListener('keydown', this.onKeyDownListener);
    }
    
    /**
     * Handle keyboard input
     */
    onKeyDown(event) {
        const app = window.app;
        if (!app) return;
        if (event.target?.closest?.('#status-help-dialog[open]')) return;

        if (this.isPlainKey(event, 'D')) {
            event.preventDefault();
            this.cycleDisplayMode();
            return;
        }

        // Ignored on key repeat, so that holding F does not flicker full screen on and off
        if (this.isPlainKey(event, 'F') && !event.repeat) {
            event.preventDefault();
            this.toggleFullscreen();
            return;
        }

        if (!app.auth?.isAuthenticated ||
            !new URLSearchParams(window.location.search).has('admin')) return;
        
        // Prevent defaults for control keys
        if (['ArrowUp', 'ArrowDown', 's', 'r', 'S', 'R', '?'].includes(event.key)) {
            event.preventDefault();
        }

        switch (event.key.toUpperCase()) {
            // Speed control: the only rate control, since the former "flow rate"
            // merely scaled the time step too.
            case 'ARROWUP':
                app.physics.timeScale = Math.min(5.0, app.physics.timeScale * 1.5);
                app.ui.showToast(`Speed: ${app.physics.timeScale.toFixed(1)}x`, 'info');
                break;
            case 'ARROWDOWN':
                app.physics.timeScale = Math.max(0.1, app.physics.timeScale / 1.5);
                app.ui.showToast(`Speed: ${app.physics.timeScale.toFixed(1)}x`, 'info');
                break;
            
            // Force sync
            case 'S':
                app.collaboration.fetchAndMerge().then(
                    synced => app.ui.showToast(
                        synced ? 'Collaboration synchronized' : 'Sync is already rate-limited',
                        synced ? 'success' : 'info'
                    ),
                    error => app.ui.showToast(error.message, 'error', 8000)
                );
                break;
            
            // Reset (if authorized)
            case 'R':
                if (app.reset.canReset()) {
                    app.ui.confirmReset();
                } else {
                    app.ui.showToast('Reset requires authentication', 'error');
                }
                break;
            
            // Toggle help
            case '?':
                this.toggleHelp();
                break;
        }
    }

    /**
     * True when a single letter key was pressed on its own, outside any text field.
     *
     * Args:
     *   event: KeyboardEvent.
     *   letter: Upper-case letter to match, for example 'D'.
     */
    isPlainKey(event, letter) {
        return event.key.toUpperCase() === letter && !event.ctrlKey && !event.metaKey &&
            !event.altKey && !event.target?.isContentEditable &&
            !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName);
    }

    cycleDisplayMode() {
        this.renderer.cycleDisplayMode();
        window.app.ui.showDisplayMode(this.renderer.displayMode);
    }

    /**
     * Enter or leave full-screen mode for the whole page.
     *
     * Browsers only accept the request inside a user gesture, which both the F key
     * and a click on the status bar provide. Safari still needs the webkit-prefixed
     * methods. Pressing Escape leaves full screen natively, without this code.
     */
    toggleFullscreen() {
        const ui = window.app?.ui;
        const leaving = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
        const method = leaving
            ? (document.exitFullscreen || document.webkitExitFullscreen)
            : (document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
        if (!method) {
            ui?.showToast('Full screen is not supported by this browser', 'error');
            return;
        }
        const target = leaving ? document : document.documentElement;
        // The Promise wrapper also turns a synchronous throw into a rejection
        new Promise(resolve => resolve(method.call(target))).catch(() =>
            ui?.showToast('Full screen was refused by the browser', 'error'));
    }
    
    /**
     * Setup mouse event listener
     */
    setupMouseListener() {
        this.onMouseDownListener = (e) => this.onMouseDown(e);
        this.onMouseMoveListener = (e) => this.onMouseMove(e);
        this.onMouseUpListener = (e) => this.onMouseUp(e);
        this.onMouseWheelListener = (e) => this.onMouseWheel(e);
        document.addEventListener('mousedown', this.onMouseDownListener);
        document.addEventListener('mousemove', this.onMouseMoveListener);
        document.addEventListener('mouseup', this.onMouseUpListener);
        document.addEventListener('wheel', this.onMouseWheelListener, { passive: false });
        // Safari encodes pinch-to-zoom as GestureEvents instead of ctrl+wheel.
        this.onGestureStartListener = (e) => this.onGestureStart(e);
        this.onGestureChangeListener = (e) => this.onGestureChange(e);
        this.onGestureEndListener = () => this.onGestureEnd();
        document.addEventListener('gesturestart', this.onGestureStartListener);
        document.addEventListener('gesturechange', this.onGestureChangeListener);
        document.addEventListener('gestureend', this.onGestureEndListener);
    }

    /**
     * Remove every document listener registered by this object.
     */
    dispose() {
        document.removeEventListener('keydown', this.onKeyDownListener);
        document.removeEventListener('mousedown', this.onMouseDownListener);
        document.removeEventListener('mousemove', this.onMouseMoveListener);
        document.removeEventListener('mouseup', this.onMouseUpListener);
        document.removeEventListener('wheel', this.onMouseWheelListener);
        document.removeEventListener('gesturestart', this.onGestureStartListener);
        document.removeEventListener('gesturechange', this.onGestureChangeListener);
        document.removeEventListener('gestureend', this.onGestureEndListener);
    }
    
    /**
     * Handle mouse down
     */
    onMouseDown(event) {
        // Only track drags on canvas
        if (event.target !== this.renderer.canvas) return;
        
        this.mouse.down = true;
        this.mouse.x = event.clientX;
        this.mouse.y = event.clientY;
    }
    
    /**
     * Handle mouse move
     */
    onMouseMove(event) {
        if (!this.mouse.down) return;
        
        const dx = event.clientX - this.mouse.x;
        const dy = event.clientY - this.mouse.y;
        
        this.cameraRotation.y += dx * 0.005;
        this.cameraRotation.x += dy * 0.005;
        
        // Clamp x rotation
        this.cameraRotation.x = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.cameraRotation.x));
        
        this.updateCameraPosition();
        
        this.mouse.x = event.clientX;
        this.mouse.y = event.clientY;
    }
    
    /**
     * Handle mouse up
     */
    onMouseUp(event) {
        this.mouse.down = false;
    }
    
    /**
     * Handle the wheel: pinch zooms, trackpad scroll pans, a mouse wheel zooms.
     *
     * Chromium/Firefox encode trackpad pinch as a wheel event with ctrlKey set;
     * Safari fires GestureEvents instead (see below). Plain trackpad scrolling
     * (two- or three-finger movement) is pixel-mode, small-delta and
     * non-ctrl, which is what tells it apart from a mouse wheel.
     */
    onMouseWheel(event) {
        // Let the help dialog scroll natively, and only zoom for the canvas:
        // anywhere else (panels, dialogs) the wheel must be left alone.
        if (event.target?.closest?.('#status-help-dialog')) return;
        if (event.target !== this.renderer.canvas) return;
        event.preventDefault();

        if (event.ctrlKey || event.metaKey) {
            this.zoomBy(event.deltaY);
            return;
        }
        const deltaMode = event.deltaMode ?? 0;
        const looksLikeMouseWheel = deltaMode === 1 || deltaMode === 2 || Math.abs(event.deltaY) > 4;
        if (looksLikeMouseWheel) {
            this.zoomBy(event.deltaY);
            return;
        }
        this.panBy(event.deltaX || 0, event.deltaY || 0);
    }

    /**
     * Safari pinch gesture (scale is relative to the start of the gesture).
     */
    onGestureStart(event) {
        if (event.cancelable !== false) event.preventDefault();
        this.gestureStartDistance = this.cameraDistance;
    }

    onGestureChange(event) {
        if (event.cancelable !== false) event.preventDefault();
        if (this.gestureStartDistance == null) return;
        this.cameraDistance = Math.max(10, Math.min(100,
            this.gestureStartDistance / (event.scale || 1)));
        this.updateCameraPosition();
    }

    onGestureEnd() {
        this.gestureStartDistance = null;
    }

    /**
     * Zoom by a wheel delta. Negative deltaY (wheel up, pinch out) zooms in.
     */
    zoomBy(deltaY) {
        const distance = this.cameraDistance * Math.exp((deltaY || 0) * 0.01);
        this.cameraDistance = Math.max(10, Math.min(100, distance));
        this.updateCameraPosition();
    }

    /**
     * Translate the camera target along the ground plane, following the fingers.
     */
    panBy(deltaX, deltaY) {
        const distance = this.cameraDistance;
        const fov = this.camera.fov ?? 55;
        const viewportHeight = (typeof window !== 'undefined' && window.innerHeight) || 800;
        const unitsPerPixel = 2 * distance * Math.tan(fov * Math.PI / 360) / viewportHeight;

        // Screen-right and screen-up as ground-plane directions: cross the
        // camera forward with its up vector, then project onto the ground.
        const t = this.cameraTarget;
        const cam = this.camera;
        let fx = t.x - cam.position.x, fy = t.y - cam.position.y, fz = t.z - cam.position.z;
        const fLen = Math.hypot(fx, fy, fz) || 1;
        fx /= fLen; fy /= fLen; fz /= fLen;
        const upX = cam.up.x ?? 0, upY = cam.up.y ?? 1, upZ = cam.up.z ?? 0;
        const rightX = fy * upZ - fz * upY, rightZ = fx * upY - fy * upX;
        const rLen = Math.hypot(rightX, rightZ);
        let rightXN = 1, rightZN = 0, upGN = { x: 0, z: -1 };
        if (rLen > 1e-6) {
            rightXN = rightX / rLen; rightZN = rightZ / rLen;
        }
        const upGroundLen = Math.hypot(upX, upZ);
        if (upGroundLen > 1e-6) {
            upGN = { x: upX / upGroundLen, z: upZ / upGroundLen };
        } else {
            // Camera looking straight down with a near-vertical up vector:
            // fall back to the forward direction projected onto the ground.
            const fLen2 = Math.hypot(fx, fz);
            if (fLen2 > 1e-6) upGN = { x: fx / fLen2, z: fz / fLen2 };
        }

        t.x += (-rightXN * deltaX + upGN.x * deltaY) * unitsPerPixel;
        t.z += (-rightZN * deltaX + upGN.z * deltaY) * unitsPerPixel;

        // Keep the target near the disk.
        const radius = Math.hypot(t.x, t.z);
        const maxRadius = 80;
        if (radius > maxRadius) {
            t.x *= maxRadius / radius;
            t.z *= maxRadius / radius;
        }

        this.updateCameraPosition();
    }

    /**
     * Update camera position based on rotation, distance and target
     */
    updateCameraPosition() {
        const distance = this.cameraDistance;
        const phi = this.cameraRotation.x;
        const theta = this.cameraRotation.y;
        const t = this.cameraTarget;

        this.camera.position.x = t.x + distance * Math.sin(theta) * Math.cos(phi);
        this.camera.position.y = t.y + distance * Math.sin(phi);
        this.camera.position.z = t.z + distance * Math.cos(theta) * Math.cos(phi);
        this.camera.up.set(-Math.sin(theta) * Math.sin(phi), Math.cos(phi),
            -Math.cos(theta) * Math.sin(phi));

        this.camera.lookAt(t.x, t.y, t.z);
    }
    
    /**
     * Toggle help panel visibility
     */
    toggleHelp() {
        const helpPanel = document.getElementById('help-panel');
        if (helpPanel) {
            helpPanel.hidden = !helpPanel.hidden;
        }
    }
}
