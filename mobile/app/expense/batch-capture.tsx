import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Linking, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, type Href } from "expo-router";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Crypto from "expo-crypto";
import * as Haptics from "expo-haptics";

import { IconSymbol } from "@/components/ui/icon-symbol";
import { COLORS, FONT, MIN_TAP } from "@/constants/expense-flow-colors";
import { useExpenseDraft } from "@/lib/expense-draft-context";
import { compressReceiptImage } from "@/lib/compress-image";
import { fetchScan, startScan, type ScanContext } from "@/lib/receipt-scans";
import { expediteNotificationChecks } from "@/lib/notification-events";
import { getSession } from "@/lib/auth";
import { useLocale } from "@/lib/i18n-context";
import { useNetwork } from "@/lib/sync/network-context";
import { labelSyncItem, queueScan } from "@/lib/sync/db";
import { copyFileToQueue, deleteQueuedPhoto } from "@/lib/sync/task-photo";
import {
  MAX_BATCH,
  POLL_MS,
  addShot,
  applyScanStatus,
  canShoot,
  doneCount,
  emptyBatch,
  inFlightCount,
  markFailed,
  markQueued,
  markScanning,
  markUploading,
  removeShot,
  scanIdsToPoll,
  type Shot,
} from "@/lib/batch-scan";

const THUMB_W = 52;
const THUMB_H = 68;

// "Scan several": the camera stays open. Each shutter press compresses the photo and starts its scan in the
// background, so the Purchaser keeps shooting while earlier receipts are still being read. Done goes to the
// same place a single snap does, where every receipt is reviewed as usual.
export default function BatchCaptureScreen() {
  const { t } = useLocale();
  const { draft, reset } = useExpenseDraft();
  const { isOnline, refreshPendingCount } = useNetwork();
  const [permission, requestPermission] = useCameraPermissions();
  const [shots, setShots] = useState<Shot[]>(emptyBatch());
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const cameraRef = useRef<CameraView>(null);
  const stripRef = useRef<ScrollViewInstance>(null);
  const capturing = useRef(false);
  // Shots finish after the screen has re-rendered, so they read the connection state from here.
  const onlineRef = useRef(isOnline);
  onlineRef.current = isOnline;

  // A Purchaser's receipts wait on Turn In. A Site Manager has no such tab: Done takes them to their
  // Requests screen, not the Tasks list.
  const isSiteManager = getSession()?.user.role === "Site Manager";
  const afterSnap = isSiteManager ? ("/site-manager/my-requests" as Href) : ("/turn-in" as Href);

  // The same context capture.tsx builds for "snap now": split mode, no request picked.
  const scanContext = useCallback(
    (fileName: string): ScanContext => ({
      mode: "split",
      ticket: null,
      fileName,
      fileType: "image",
      ...(draft.scope ? { projectIds: draft.scope.projectIds, projectNames: draft.scope.projectNames } : {}),
    }),
    [draft.scope]
  );

  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) requestPermission();
  }, [permission, requestPermission]);

  // Ask the server how the scans in flight are going until each one is Ready or Failed.
  const pollKey = scanIdsToPoll(shots).join(",");
  useEffect(() => {
    if (!pollKey) return;
    const ids = pollKey.split(",");
    let stopped = false;
    const timer = setInterval(async () => {
      for (const id of ids) {
        try {
          const scan = await fetchScan(id);
          if (!stopped && scan.status !== "Scanning") setShots((prev) => applyScanStatus(prev, id, scan.status));
        } catch {
          // No signal for a moment: ask again on the next tick.
        }
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [pollKey]);

  // Keep the newest thumbnail in view.
  const count = shots.length;
  useEffect(() => {
    if (count) stripRef.current?.scrollToEnd({ animated: true });
  }, [count]);

  const update = (fn: (prev: Shot[]) => Shot[]) => setShots(fn);

  // Kept on the phone: it is uploaded for reading on reconnect (lib/sync/sync.js).
  async function saveOnPhone(id: string, uri: string, fileName: string) {
    const session = getSession();
    if (!session) return update((p) => markFailed(p, id, "no_session"));
    let copied: string | null = null;
    try {
      copied = await copyFileToQueue(uri, fileName);
      const scanId = Crypto.randomUUID();
      const result = queueScan({
        scanId,
        userId: session.user.id,
        filePath: copied,
        fileName,
        fileType: "image",
        mimeType: "image/jpeg",
        context: scanContext(fileName),
      });
      if (!result.queued) {
        await deleteQueuedPhoto(copied);
        setNotice(result.message ?? t("mx.save_failed"));
        return update((p) => markFailed(p, id, result.reason ?? "queue"));
      }
      labelSyncItem({ itemId: scanId, userId: session.user.id, kind: "scan", title: fileName, project: null });
      refreshPendingCount();
      update((p) => markQueued(p, id, scanId));
    } catch {
      if (copied) await deleteQueuedPhoto(copied);
      update((p) => markFailed(p, id, "queue"));
    }
  }

  // Compress, then upload (or queue). Runs in the background: the shutter never waits for it.
  async function processShot(id: string, photo: { uri: string; width: number; height: number }) {
    const fileName = `receipt-${id.slice(0, 8)}.jpg`;
    let uri = photo.uri;
    try {
      const small = await compressReceiptImage(photo.uri, photo.width, photo.height);
      uri = small.uri;
    } catch (err) {
      // Upload the original rather than lose the shot.
      console.warn("Image compression failed; using the original:", err);
    }
    update((p) => markUploading(p, id, uri));

    if (!onlineRef.current) return saveOnPhone(id, uri, fileName);
    try {
      const scan = await startScan({ type: "image", name: fileName, uri, mimeType: "image/jpeg" }, scanContext(fileName));
      expediteNotificationChecks();
      update((p) => markScanning(p, id, scan.scanID));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const network = /network|connect|timed out|unreachable/i.test(message);
      // The connection dropped mid-upload: keep the shot on the phone instead.
      if (network) return saveOnPhone(id, uri, fileName);
      update((p) => markFailed(p, id, "upload"));
    }
  }

  async function shoot() {
    const camera = cameraRef.current;
    if (!camera || !ready || capturing.current || !canShoot(shots)) return;
    capturing.current = true;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setNotice(null);
    try {
      const photo = await camera.takePictureAsync({ quality: 1 });
      const id = Crypto.randomUUID();
      update((p) => addShot(p, { id, uri: photo.uri }));
      void processShot(id, photo);
    } catch (err) {
      console.warn("takePictureAsync failed:", err);
      setNotice(t("mx.batch_camera_error"));
    } finally {
      capturing.current = false;
    }
  }

  function finish() {
    const waiting = inFlightCount(shots);
    if (waiting > 0) return Alert.alert(t("mx.batch_wait_title"), t("mx.batch_wait_body", { count: waiting }));
    reset();
    router.replace(afterSnap);
  }

  function close() {
    const waiting = inFlightCount(shots);
    if (waiting > 0) return Alert.alert(t("mx.batch_wait_title"), t("mx.batch_wait_body", { count: waiting }));
    if (router.canGoBack()) router.back();
    else router.replace("/expense/capture");
  }

  const done = useMemo(() => doneCount(shots), [shots]);
  const full = !canShoot(shots);

  if (!permission) return <View style={styles.root} />;

  if (!permission.granted) {
    return (
      <SafeAreaView style={styles.root}>
        <View style={styles.topBar}>
          <Pressable onPress={close} style={styles.closeButton} accessibilityRole="button" accessibilityLabel={t("mx.batch_close")}>
            <IconSymbol name="chevron.left" size={26} color="#FFFFFF" />
          </Pressable>
        </View>
        <View style={styles.permission}>
          <Text style={styles.permissionTitle}>{t("mx.camera_needed_title")}</Text>
          <Text style={styles.permissionBody}>{t("mx.enable_settings")}</Text>
          <Pressable
            onPress={() => (permission.canAskAgain ? requestPermission() : Linking.openSettings())}
            style={styles.doneButton}
            accessibilityRole="button"
          >
            <Text style={styles.doneText}>{t("mx.camera_needed_title")}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
      <View style={styles.topBar}>
        <Pressable onPress={close} style={styles.closeButton} accessibilityRole="button" accessibilityLabel={t("mx.batch_close")}>
          <IconSymbol name="chevron.left" size={26} color="#FFFFFF" />
        </Pressable>
        <Text style={styles.counter} accessibilityLiveRegion="polite">
          {shots.filter((s) => s.status !== "failed").length}/{MAX_BATCH}
        </Text>
        <View style={styles.closeButton} />
      </View>

      <View style={styles.cameraWrap}>
        <CameraView ref={cameraRef} style={styles.camera} facing="back" onCameraReady={() => setReady(true)} />
        <Text style={styles.hint} pointerEvents="none">
          {full ? t("mx.batch_limit", { max: MAX_BATCH }) : !isOnline ? t("mx.offline_note") : t("mx.batch_hint")}
        </Text>
      </View>

      {notice ? <Text style={styles.notice} accessibilityRole="alert">{notice}</Text> : null}

      <ScrollView
        ref={stripRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.stripScroll}
        contentContainerStyle={styles.strip}
      >
        {shots.map((shot) => (
          <Thumb key={shot.id} shot={shot} onRemove={() => setShots((p) => removeShot(p, shot.id))} />
        ))}
      </ScrollView>

      <View style={styles.controls}>
        <View style={styles.side} />
        <Pressable
          onPress={shoot}
          disabled={!ready || full}
          style={({ pressed }) => [styles.shutterRing, (!ready || full) && styles.shutterOff, pressed && styles.shutterPressed]}
          accessibilityRole="button"
          accessibilityLabel={t("mx.take_photo")}
        >
          <View style={styles.shutterCore} />
        </Pressable>
        <View style={styles.side}>
          <Pressable
            onPress={finish}
            disabled={done === 0}
            style={[styles.doneButton, done === 0 && styles.doneOff]}
            accessibilityRole="button"
          >
            <Text style={styles.doneText}>{t("mx.batch_done", { count: done })}</Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
}

function Thumb({ shot, onRemove }: { shot: Shot; onRemove: () => void }) {
  const { t } = useLocale();
  const busy = shot.status === "compressing" || shot.status === "uploading" || shot.status === "scanning";
  const label =
    shot.status === "ready" ? t("mx.batch_ready")
    : shot.status === "queued" ? t("mx.batch_queued")
    : shot.status === "failed" ? (shot.scanId ? t("mx.batch_shot_read_failed") : t("mx.batch_shot_failed"))
    : t("mx.batch_reading");
  const removable = shot.status === "failed";
  return (
    <Pressable
      onPress={removable ? onRemove : undefined}
      disabled={!removable}
      accessibilityRole={removable ? "button" : "image"}
      accessibilityLabel={removable ? `${label} ${t("mx.batch_remove")}` : label}
      style={[styles.thumb, shot.status === "failed" && styles.thumbFailed, shot.status === "ready" && styles.thumbReady]}
    >
      <Image source={{ uri: shot.uri }} style={styles.thumbImage} resizeMode="cover" />
      <View style={styles.badge}>
        {busy ? <ActivityIndicator size="small" color="#FFFFFF" /> : null}
        {shot.status === "queued" ? <IconSymbol name="clock.fill" size={18} color="#FFFFFF" /> : null}
        {shot.status === "ready" ? <IconSymbol name="checkmark.circle.fill" size={20} color={COLORS.successBg} /> : null}
        {shot.status === "failed" ? <IconSymbol name="xmark.circle.fill" size={20} color={COLORS.errorFill} /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.dark },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, minHeight: MIN_TAP + 4 },
  closeButton: { width: MIN_TAP, height: MIN_TAP, alignItems: "center", justifyContent: "center" },
  counter: { color: "#FFFFFF", fontSize: 15, fontFamily: FONT.bold, fontVariant: ["tabular-nums"] },

  cameraWrap: { flex: 1, marginHorizontal: 12, borderRadius: 16, overflow: "hidden", backgroundColor: "#000000" },
  camera: { flex: 1 },
  hint: {
    position: "absolute", left: 12, right: 12, bottom: 12, textAlign: "center",
    color: "#FFFFFF", fontSize: 13, fontFamily: FONT.semibold, lineHeight: 18,
    backgroundColor: "rgba(28,26,23,0.72)", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 10, overflow: "hidden",
  },
  notice: { color: COLORS.errorFill, textAlign: "center", fontSize: 13, fontFamily: FONT.medium, marginTop: 8, paddingHorizontal: 16 },

  stripScroll: { flexGrow: 0, minHeight: THUMB_H + 20 },
  strip: { alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  thumb: { width: THUMB_W, height: THUMB_H, borderRadius: 8, overflow: "hidden", borderWidth: 2, borderColor: "transparent", backgroundColor: "#000000" },
  thumbReady: { borderColor: COLORS.success },
  thumbFailed: { borderColor: COLORS.errorBorder },
  thumbImage: { width: "100%", height: "100%" },
  badge: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },

  controls: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingBottom: 12, paddingTop: 4 },
  side: { flex: 1, alignItems: "flex-end", justifyContent: "center" },
  shutterRing: { width: 76, height: 76, borderRadius: 38, borderWidth: 4, borderColor: "#FFFFFF", alignItems: "center", justifyContent: "center" },
  shutterCore: { width: 58, height: 58, borderRadius: 29, backgroundColor: "#FFFFFF" },
  shutterPressed: { opacity: 0.8, transform: [{ scale: 0.96 }] },
  shutterOff: { opacity: 0.35 },
  doneButton: { minHeight: MIN_TAP, borderRadius: 12, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.primary },
  doneOff: { opacity: 0.4 },
  doneText: { color: "#FFFFFF", fontSize: 15, fontFamily: FONT.bold },

  permission: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, paddingHorizontal: 24 },
  permissionTitle: { color: "#FFFFFF", fontSize: 18, fontFamily: FONT.extrabold, textAlign: "center" },
  permissionBody: { color: "#E8E3D8", fontSize: 14, fontFamily: FONT.regular, textAlign: "center" },
});
