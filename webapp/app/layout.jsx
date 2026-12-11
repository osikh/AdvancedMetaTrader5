import './globals.css';

export const metadata = { title: 'TradingView clone', description: 'Canvas trading chart built with React + Next.js' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
