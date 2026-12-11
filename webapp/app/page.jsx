'use client';
import dynamic from 'next/dynamic';

// The chart is canvas + browser APIs only, so render it on the client.
const App = dynamic(() => import('../components/App'), { ssr: false, loading: () => <div className="boot">Loading market data…</div> });

export default function Page() {
  return <App />;
}
