import React, { useState, useMemo, useEffect } from 'react';
import { X, Copy, Check, Mail, FileText, Code2 } from 'lucide-react';
import { Household, TempleInfo, TempleProfile } from '../types';
import {
  generateNenshiEmailHtml,
  generateNenshiEmailPlainText,
  copyHtmlToClipboard,
} from '../utils/nenshiEmailUtils';

interface NenshiEmailModalProps {
  isOpen: boolean;
  onClose: () => void;
  mapNumber: number;
  households: Household[];
  templeInfo: TempleInfo;
  temples?: TempleProfile[];
}

export const NenshiEmailModal: React.FC<NenshiEmailModalProps> = ({
  isOpen,
  onClose,
  mapNumber,
  households,
  templeInfo,
  temples = [],
}) => {
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html');
  const [copiedMode, setCopiedMode] = useState<'html' | 'text' | null>(null);
  const [autoCopyNote, setAutoCopyNote] = useState<string>('');

  const htmlContent = useMemo(
    () =>
      generateNenshiEmailHtml({
        mapNumber,
        households,
        templeInfo,
        temples,
      }),
    [mapNumber, households, templeInfo, temples]
  );

  const plainTextContent = useMemo(
    () =>
      generateNenshiEmailPlainText({
        mapNumber,
        households,
        templeInfo,
        temples,
      }),
    [mapNumber, households, templeInfo, temples]
  );

  const emailSubject = `【年始・月廻り等 訪問マップ】マップ ${mapNumber} 巡回計画（${households.length}軒）`;

  // モーダルオープン時にHTML表＋テキストを自動コピー
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    copyHtmlToClipboard(htmlContent, plainTextContent).then((ok) => {
      if (!active) return;
      if (ok) {
        setCopiedMode('html');
        setAutoCopyNote('クリップボードへコピーしました。ご利用のメーラー本文にそのまま貼り付け（Ctrl+V / ⌘+V）できます。');
      } else {
        setAutoCopyNote('下の「HTML表をコピー」または「テキストをコピー」ボタンを押してメーラーへ貼り付けてください。');
      }
    });
    return () => {
      active = false;
    };
  }, [isOpen, htmlContent, plainTextContent]);

  if (!isOpen) return null;

  const handleCopyHtml = async () => {
    const ok = await copyHtmlToClipboard(htmlContent, plainTextContent);
    if (ok) {
      setCopiedMode('html');
      setAutoCopyNote('HTML表形式でコピーしました。Gmail・Outlook・Appleメール等の本文へそのまま貼り付けできます。');
    }
  };

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(plainTextContent);
      setCopiedMode('text');
      setAutoCopyNote('プレーンテキスト形式でコピーしました。メーラーやLINE・メモ帳へ貼り付けできます。');
    } catch {
      // fallback
      const ta = document.createElement('textarea');
      ta.value = plainTextContent;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopiedMode('text');
      setAutoCopyNote('プレーンテキスト形式でコピーしました。');
    }
  };

  const handleCopySubject = async () => {
    try {
      await navigator.clipboard.writeText(emailSubject);
      setAutoCopyNote(`件名「${emailSubject}」をコピーしました。`);
    } catch {
      // ignore
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 font-sans">
      <div className="bg-white w-full max-w-3xl max-h-[92vh] flex flex-col border-2 border-[#1A1A1A] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="bg-[#1A1A1A] text-white px-5 py-3.5 flex items-center justify-between border-b-2 border-[#D4AF37] shrink-0">
          <div className="flex items-center gap-2.5">
            <Mail className="w-5 h-5 text-[#D4AF37]" />
            <div>
              <h2 className="text-base font-serif font-bold tracking-wider">
                マップ {mapNumber} 巡回計画 メール用コピー（全 {households.length} 軒）
              </h2>
              <p className="text-[11px] text-gray-300">
                メーラーやLINE等へそのまま貼り付けできる形式でコピーします
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-gray-400 hover:text-white hover:bg-gray-800 rounded-xs cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Status & Copy Controls */}
        <div className="bg-[#FAF7F0] border-b border-[#D1CEC7] p-4 space-y-3 shrink-0">
          {autoCopyNote && (
            <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 px-3 py-2 text-xs font-bold flex items-center gap-2 rounded-xs">
              <Check className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{autoCopyNote}</span>
            </div>
          )}

          {/* 件名コピー行 */}
          <div className="flex items-center gap-2 bg-white border border-gray-300 px-3 py-1.5 rounded-xs text-xs">
            <span className="font-bold text-gray-500 shrink-0">件名例:</span>
            <span className="flex-1 font-bold text-[#1A1A1A] truncate">{emailSubject}</span>
            <button
              type="button"
              onClick={handleCopySubject}
              className="px-2 py-0.5 bg-gray-100 hover:bg-gray-200 border border-gray-300 text-[11px] font-bold text-gray-700 rounded-xs shrink-0 cursor-pointer"
            >
              件名をコピー
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyHtml}
                className="px-4 py-2 bg-indigo-900 hover:bg-indigo-800 text-white text-xs font-black rounded-xs flex items-center gap-1.5 shadow cursor-pointer"
              >
                {copiedMode === 'html' ? <Check className="w-4 h-4 text-[#D4AF37]" /> : <Copy className="w-4 h-4" />}
                <span>HTML表をコピー（メーラー貼付推奨）</span>
              </button>
              <button
                type="button"
                onClick={handleCopyText}
                className="px-3.5 py-2 bg-white hover:bg-gray-100 text-gray-800 border border-gray-400 text-xs font-bold rounded-xs flex items-center gap-1.5 cursor-pointer"
              >
                {copiedMode === 'text' ? <Check className="w-4 h-4 text-emerald-700" /> : <FileText className="w-4 h-4" />}
                <span>テキスト形式でコピー</span>
              </button>
            </div>

            <div className="flex items-center bg-white border border-gray-300 rounded-xs overflow-hidden text-xs font-bold">
              <button
                type="button"
                onClick={() => setViewMode('html')}
                className={`px-2.5 py-1.5 flex items-center gap-1 cursor-pointer ${
                  viewMode === 'html' ? 'bg-[#1A1A1A] text-[#D4AF37]' : 'text-gray-600 hover:bg-gray-50'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>HTML表プレビュー</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('text')}
                className={`px-2.5 py-1.5 border-l border-gray-300 flex items-center gap-1 cursor-pointer ${
                  viewMode === 'text' ? 'bg-[#1A1A1A] text-[#D4AF37]' : 'text-gray-600 hover:bg-gray-50'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>テキスト</span>
              </button>
            </div>
          </div>
        </div>

        {/* Preview Area */}
        <div className="flex-1 overflow-y-auto p-4 bg-stone-100">
          {viewMode === 'html' ? (
            <div
              className="bg-white p-4 border border-stone-300 shadow-xs"
              dangerouslySetInnerHTML={{ __html: htmlContent }}
            />
          ) : (
            <pre className="bg-white p-4 border border-stone-300 text-xs font-mono whitespace-pre-wrap text-gray-800 leading-relaxed">
              {plainTextContent}
            </pre>
          )}
        </div>

        {/* Footer */}
        <div className="bg-[#FAF7F0] border-t border-[#D1CEC7] px-5 py-3 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-1.5 bg-[#1A1A1A] hover:bg-gray-800 text-white text-xs font-bold rounded-xs cursor-pointer"
          >
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
};
