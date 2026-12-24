"use client";

import React, { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { Camera, ChevronLeft, ChevronRight, Copy, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form-controls";
import { QrChunkAssembler } from "@/lib/nearby/qr-codec";

export function QrDisplay({
  chunks,
  rawCopyText,
  label,
}: {
  chunks: string[];
  rawCopyText: string;
  label: string;
}) {
  const [partIdx, setPartIdx] = useState(0);
  const [dataUrl, setDataUrl] = useState<string>("");

  useEffect(() => {
    setPartIdx(0);
  }, [chunks]);

  useEffect(() => {
    const active = chunks[partIdx];
    if (!active) return;
    void QRCode.toDataURL(active, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 280,
      color: { dark: "#050814", light: "#F8FAFF" },
    })
      .then(setDataUrl)
      .catch(() => setDataUrl(""));
  }, [chunks, partIdx]);

  if (chunks.length === 0) return null;

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="rounded-2xl bg-white p-3 shadow-lg">
        {dataUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={dataUrl}
            alt={label}
            className="h-56 w-56 sm:h-64 sm:w-64 object-contain"
          />
        ) : (
          <div className="flex h-56 w-56 items-center justify-center text-xs text-slate-600">
            Generating QR...
          </div>
        )}
      </div>

      {chunks.length > 1 && (
        <div className="flex items-center gap-2 text-xs">
          <Button
            size="sm"
            variant="glass"
            disabled={partIdx === 0}
            onClick={() => setPartIdx((i) => Math.max(0, i - 1))}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="font-mono">
            Part {partIdx + 1} / {chunks.length}
          </span>
          <Button
            size="sm"
            variant="glass"
            disabled={partIdx === chunks.length - 1}
            onClick={() => setPartIdx((i) => Math.min(chunks.length - 1, i + 1))}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      <Button
        size="sm"
        variant="glass"
        onClick={() => {
          void navigator.clipboard.writeText(rawCopyText);
          toast.success("Pairing payload copied.");
        }}
      >
        <Copy className="h-3.5 w-3.5" />
        Copy manual pairing code
      </Button>
    </div>
  );
}

export function QrScannerInput({
  onDecoded,
  placeholder = "Paste pairing code here if camera is unavailable...",
}: {
  onDecoded: (encodedPayload: string) => void;
  placeholder?: string;
}) {
  const [manualText, setManualText] = useState("");
  const [scanning, setScanning] = useState(false);
  const [chunkProgress, setChunkProgress] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const assemblerRef = useRef(new QrChunkAssembler());
  const fileRef = useRef<HTMLInputElement>(null);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setScanning(false);
  };

  useEffect(() => () => stopCamera(), []);

  const handleFrameText = (raw: string) => {
    const res = assemblerRef.current.addFrame(raw);
    if (res.status === "partial") {
      setChunkProgress(`Scanned part ${res.received}/${res.total} — show next QR part`);
      return;
    }
    if (res.status === "invalid") {
      toast.error(res.error);
      return;
    }
    setChunkProgress(null);
    stopCamera();
    onDecoded(res.encoded);
  };

  const startCamera = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error("Camera scanning unavailable in this browser. Use image upload or manual paste.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      setScanning(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      const tick = () => {
        if (!streamRef.current || !videoRef.current || !ctx) return;
        const v = videoRef.current;
        if (v.readyState === v.HAVE_ENOUGH_DATA) {
          canvas.width = v.videoWidth;
          canvas.height = v.videoHeight;
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const hit = jsQR(img.data, img.width, img.height);
          if (hit?.data) {
            handleFrameText(hit.data);
            return;
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch {
      toast.error("Camera permission denied. Paste the pairing code manually instead.");
      stopCamera();
    }
  };

  const scanImageFile = async (file: File) => {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const hit = jsQR(img.data, img.width, img.height);
    if (hit?.data) {
      handleFrameText(hit.data);
    } else {
      toast.error("No QR code detected in that image.");
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={scanning ? "danger" : "glass"}
          onClick={() => (scanning ? stopCamera() : void startCamera())}
        >
          <Camera className="h-3.5 w-3.5" />
          {scanning ? "Stop camera" : "Scan with camera"}
        </Button>

        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void scanImageFile(f);
          }}
        />
        <Button
          size="sm"
          variant="glass"
          onClick={() => fileRef.current?.click()}
        >
          <Upload className="h-3.5 w-3.5" />
          Scan QR image
        </Button>
      </div>

      {scanning && (
        <video
          ref={videoRef}
          playsInline
          muted
          className="w-full max-w-xs rounded-2xl border border-[var(--glass-border-strong)]"
        />
      )}

      {chunkProgress && (
        <p className="text-xs font-medium text-cyan-400">{chunkProgress}</p>
      )}

      <div className="space-y-2">
        <Textarea
          value={manualText}
          onChange={(e) => setManualText(e.target.value)}
          placeholder={placeholder}
          className="font-mono text-xs min-h-[76px]"
        />
        <Button
          size="sm"
          disabled={!manualText.trim()}
          onClick={() => {
            handleFrameText(manualText);
            setManualText("");
          }}
        >
          Verify &amp; load pairing code
        </Button>
      </div>
    </div>
  );
}
