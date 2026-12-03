export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading referrals" className="stack">
      <div className="skeleton" style={{ height: 30, width: 220 }} />
      <div className="skeleton" style={{ height: 130 }} />
      <div className="grid grid-2">
        <div className="skeleton" style={{ height: 220 }} />
        <div className="skeleton" style={{ height: 220 }} />
      </div>
    </div>
  );
}
