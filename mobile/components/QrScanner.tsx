import { createElement, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useTranslation } from "react-i18next";
import jsQR from "jsqr";
import { ColorsType } from "../constants/colors";
import { FONT } from "../constants/typography";
import { useThemeColors, getThemedStyles } from "../hooks/useThemeColors";

// Web only: the installed web app can't receive a QR scanned by the phone's
// camera (that opens the browser instead), so it scans in-app. The Android
// app will get deep links instead.
export const canScanQr =
  Platform.OS === "web" && typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);

// The back camera, inline; calls onResult once with the QR's text.
export default function QrScanner({ onResult, onCancel }: { onResult: (text: string) => void; onCancel: () => void }) {
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement | null>(null);
  const done = useRef(onResult);
  done.current = onResult;
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const tick = () => {
      if (stopped) return;
      const v = video.current;
      if (v && ctx && v.videoWidth) {
        // Decoding a smaller copy is plenty for a QR and keeps phones cool.
        const scale = Math.min(1, 640 / v.videoWidth);
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const code = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, {
          inversionAttempts: "dontInvert",
        });
        if (code?.data) {
          stopped = true;
          stream?.getTracks().forEach((track) => track.stop());
          done.current(code.data);
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" } })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((track) => track.stop());
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play();
        }
        frame = requestAnimationFrame(tick);
      })
      .catch(() => setBlocked(true));
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return (
    <View style={styles.box}>
      {blocked ? (
        <Text style={styles.hint}>{t("books.cameraBlocked")}</Text>
      ) : (
        <>
          {/* iPhones only play inline, muted camera video without a tap. */}
          {createElement("video", { ref: video, playsInline: true, muted: true, style: videoStyle })}
          <Text style={styles.hint}>{t("books.scanHint")}</Text>
        </>
      )}
      <TouchableOpacity onPress={onCancel} style={styles.cancel} hitSlop={8}>
        <Text style={styles.cancelText}>{t("common.cancel")}</Text>
      </TouchableOpacity>
    </View>
  );
}

const videoStyle = { width: "100%", maxHeight: 320, objectFit: "cover", borderRadius: 12, background: "#000" };

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
    box: { marginTop: 10, alignItems: "center" },
    hint: { fontSize: FONT.small, color: Colors.textSecondary, marginTop: 8, textAlign: "center" },
    cancel: { paddingVertical: 10 },
    cancelText: { fontSize: FONT.body, color: Colors.textSecondary },
  });
}
