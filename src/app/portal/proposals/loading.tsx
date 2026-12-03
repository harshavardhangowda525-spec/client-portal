export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading proposal" className="stack">
      <div className="skeleton" style={{ height: 32, width: 260 }} />
      <div className="skeleton" style={{ height: 140 }} />
      <div className="skeleton" style={{ height: 220 }} />
    </div>
  );
}
