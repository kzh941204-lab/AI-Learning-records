import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Potarange",
  description: "会议助手：录音、转写、总结"
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}

