"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  /**
   * Stacking layer. Default "z-50" (same as the other app overlays). The sign-in
   * window passes a higher layer because it is opened FROM other windows (listing
   * form, property card, catalog) and must appear above them, not behind.
   */
  layerClassName?: string;
}

export function Modal({ isOpen, onClose, title, children, layerClassName = "z-50" }: ModalProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // Restore what was there before (another open window may still need the page locked).
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!mounted) return null;

  // Rendered into <body>, so no parent stacking context, transform or overflow can hide it.
  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <div className={`fixed inset-0 ${layerClassName} flex items-center justify-center p-4 sm:p-6`}>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
            className="fixed inset-0 bg-[#0b3824]/30 backdrop-blur-md backdrop-saturate-150"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: "spring", damping: 25, stiffness: 350 }}
            className="relative w-full max-w-md overflow-hidden rounded-3xl lg-glass !bg-white/90 p-6 z-10"
          >
            <div className="flex items-center justify-between pb-4">
              {title ? (
                <h3 className="text-lg font-semibold tracking-tight text-brand-dark">
                  {title}
                </h3>
              ) : (
                <div />
              )}
              <button
                onClick={onClose}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-brand-light/60 text-brand-muted hover:bg-brand-light hover:text-brand-dark transition-colors"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {children}
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}
