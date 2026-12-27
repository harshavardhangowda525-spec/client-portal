/**
 * Seasonal snowfall behind the whole portal (it shows in every empty space, never over a card): three layers of flakes (far, near, a few big soft ones close up) and
 * slowly spinning crystals. Pure CSS, rendered on the server: no script, never blocks a click (pointer-events: none),
 * and it stops for anyone who has "reduce motion" turned on.
 */
const rnd = (i: number, k: number) => { const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };

export function Snow({ count = 90 }: { count?: number }) {
  const flakes = Array.from({ length: count }, (_, i) => {
    const near = rnd(i, 6) > 0.84;
    const size = near ? 8 + rnd(i, 1) * 6 : 2 + rnd(i, 1) * 4;
    return {
      left: `${(rnd(i, 2) * 100).toFixed(2)}%`, width: size, height: size,
      opacity: near ? 0.5 : 0.4 + rnd(i, 3) * 0.5, filter: near ? "blur(1.5px)" : undefined,
      animationDuration: `${(near ? 9 + rnd(i, 4) * 6 : 12 + rnd(i, 4) * 14).toFixed(1)}s`, animationDelay: `-${(rnd(i, 5) * 26).toFixed(1)}s`,
    };
  });
  const crystals = Array.from({ length: Math.round(count / 9) }, (_, i) => {
    const size = 14 + rnd(i, 11) * 14;
    return { left: `${(rnd(i, 12) * 100).toFixed(2)}%`, width: size, height: size, opacity: 0.45 + rnd(i, 13) * 0.4,
      animationDuration: `${(16 + rnd(i, 14) * 12).toFixed(1)}s`, animationDelay: `-${(rnd(i, 15) * 28).toFixed(1)}s` };
  });
  return (
    <div className="snow" aria-hidden="true">
      {flakes.map((s, i) => <span key={i} className="snow-flake" style={s} />)}
      {crystals.map((s, i) => (
        <svg key={`c${i}`} className="snow-crystal" style={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
          <path d="M12 2v20M3.3 7l17.4 10M20.7 7 3.3 17M9.5 3.5 12 6l2.5-2.5M9.5 20.5 12 18l2.5 2.5M3.6 10.4 5.7 9l-.4-2.6M20.4 13.6 18.3 15l.4 2.6M20.4 10.4 18.3 9l.4-2.6M3.6 13.6 5.7 15l-.4 2.6" />
        </svg>
      ))}
      <svg className="snow-drift" viewBox="0 0 1440 150" preserveAspectRatio="none">
        <path d="M0 70 C 180 30 320 90 520 60 S 860 25 1040 62 S 1300 100 1440 56 L 1440 150 L 0 150 Z" fill="#e6edff" opacity=".22" />
        <path d="M0 108 C 220 78 400 122 640 98 S 1000 76 1200 104 S 1380 118 1440 104 L 1440 150 L 0 150 Z" fill="#eef3ff" opacity=".55" />
      </svg>
    </div>
  );
}
