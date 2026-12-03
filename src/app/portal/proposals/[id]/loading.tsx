export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading proposal" className="stack">
      <div className="skeleton" style={{ height: 36, width: 320 }} />
      <div className="grid grid-main">
        <div className="skeleton" style={{ height: 480 }} />
        <div className="stack">
          <div className="skeleton" style={{ height: 210 }} />
          <div className="skeleton" style={{ height: 150 }} />
        </div>
      </div>
    </div>
  );
}
