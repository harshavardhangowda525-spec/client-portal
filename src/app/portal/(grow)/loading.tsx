export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading" className="stack">
      <div className="skeleton" style={{ height: 30, width: 240 }} />
      <div className="grid grid-3">
        <div className="skeleton" style={{ height: 200 }} />
        <div className="skeleton" style={{ height: 200 }} />
        <div className="skeleton" style={{ height: 200 }} />
      </div>
    </div>
  );
}
