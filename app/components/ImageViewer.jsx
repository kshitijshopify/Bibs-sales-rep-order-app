/* eslint-disable react/prop-types -- plain JS app */
// A product image at full size, over everything else. Sales reps show it to customers in
// the store. Click anywhere, the × button or Escape (handled by the product window) closes it.
// It also asks the browser for real full screen; inside the Shopify admin iframe that can be
// refused, and the image then simply fills the app window.
import { useEffect, useRef, useState } from "react";

export function ImageViewer({ src, fallback, alt, onClose }) {
  const ref = useRef(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const node = ref.current;
    let entered = false;
    // Leaving real full screen with Escape closes the viewer too.
    const onChange = () => {
      if (entered && !document.fullscreenElement) onClose();
    };
    document.addEventListener("fullscreenchange", onChange);
    try {
      const request = node?.requestFullscreen?.();
      if (request && typeof request.then === "function") {
        request
          .then(() => {
            entered = true;
          })
          .catch(() => {});
      }
    } catch {
      // not allowed here: the image fills the window instead
    }
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement && document.fullscreenElement === node) {
        try {
          document.exitFullscreen?.()?.catch?.(() => {});
        } catch {
          // ignore
        }
      }
    };
  }, [onClose]);

  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-element-interactions
    <div className="sro-viewer" ref={ref} role="dialog" aria-modal="true" aria-label={alt || "Product image"} onClick={onClose}>
      <button type="button" className="sro-icon-button sro-viewer__close" aria-label="Close image" onClick={onClose}>
        ×
      </button>
      <img src={failed && fallback ? fallback : src} alt={alt || ""} onError={() => setFailed(true)} />
    </div>
  );
}
