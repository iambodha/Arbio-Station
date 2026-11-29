import { useEffect, useState } from 'react';

/** QR code for a link or an otpauth:// URI, rendered on the device (the value never leaves it). */
export function Qr({ value, label, size = 200 }: { value: string; label: string; size?: number }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setSvg(null);
    setFailed(false);
    // Loaded on demand: only the link and enrolment screens need it.
    import('qrcode')
      .then((m) => m.default.toString(value, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', width: size }))
      .then(
      (s) => live && setSvg(s),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [value, size]);
  if (failed) return null;
  return (
    <div
      role="img"
      aria-label={label}
      className="inline-block rounded-lg bg-white p-2"
      style={{ width: size + 16, height: size + 16 }}
      // The SVG comes from the qrcode library for our own value; it holds no user markup.
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    />
  );
}
