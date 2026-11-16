import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import * as Haptics from 'expo-haptics';
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors } from '../constants/Colors';
import { Type } from '../constants/Type';
import {
  Detection,
  captureTimeOf,
  describeDetection,
  formatCaptureTime,
  photoCacheKey,
} from '../lib/huntData';
import { Icon } from './Icon';

// Full-screen photo viewer, Photos-app style: swipe left/right between photos,
// pinch or double-tap to zoom, tap to hide the chrome, swipe down to close.
//
// Zoom is UIScrollView's own (maximumZoomScale on an iOS ScrollView) rather
// than a gesture library re-implementing it — which is why it has the real
// rubber-banding, and why a zoomed photo pans to its edge and then hands the
// swipe to the pager exactly as Photos does. The pager and the zoom views are
// both native scroll views; UIKit arbitrates between them.

const MAX_ZOOM = 5;
const DOUBLE_TAP_MS = 260;

export function PhotoViewer({
  items,
  urls,
  index,
  onClose,
  onEndReached,
}: {
  items: Detection[];
  urls: Map<number, string>;
  /** Index to open at; null = closed. */
  index: number | null;
  onClose: () => void;
  /** Called near the end of the list, so the viewer can page past what the grid has loaded. */
  onEndReached?: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const reduce = useReducedMotion();
  const insets = useSafeAreaInsets();
  const [current, setCurrent] = useState(index ?? 0);
  const [chrome, setChrome] = useState(true);
  const listRef = useRef<FlatList<Detection>>(null);

  useEffect(() => {
    if (index != null) {
      setCurrent(index);
      setChrome(true);
    }
  }, [index]);

  const onMomentumEnd = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / width);
    if (i !== current) {
      setCurrent(i);
      Haptics.selectionAsync().catch(() => {});
    }
  }, [width, current]);

  const item = items[current];

  return (
    <Modal
      visible={index != null}
      animationType={reduce ? 'none' : 'fade'}
      presentationStyle="overFullScreen"
      transparent
      statusBarTranslucent
      onRequestClose={onClose}
      supportedOrientations={['portrait', 'landscape']}
    >
      <StatusBar hidden={!chrome} barStyle="light-content" animated />
      <View style={styles.root} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        {index != null && (
          <FlatList
            ref={listRef}
            data={items}
            keyExtractor={(d) => String(d.id)}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            initialScrollIndex={Math.min(index, Math.max(0, items.length - 1))}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            onMomentumScrollEnd={onMomentumEnd}
            onEndReached={onEndReached}
            onEndReachedThreshold={3}
            windowSize={3}
            initialNumToRender={1}
            maxToRenderPerBatch={2}
            renderItem={({ item: d }) => (
              <ZoomPage
                detection={d}
                url={urls.get(d.id)}
                width={width}
                height={height}
                onTap={() => setChrome((c) => !c)}
                onDismiss={onClose}
              />
            )}
          />
        )}

        {chrome && item ? (
          <>
            <Animated.View entering={reduce ? undefined : FadeIn.duration(150)} exiting={reduce ? undefined : FadeOut.duration(150)} style={[styles.top, { paddingTop: insets.top + 6 }]}>
              <Pressable onPress={onClose} hitSlop={12} style={styles.roundBtn} accessibilityRole="button" accessibilityLabel="Close photo">
                <Icon sf="xmark" fallback="close" size={15} color={Colors.label} weight="semibold" />
              </Pressable>
              <Text style={[Type.subhead, styles.counter]}>
                {current + 1} of {items.length}
              </Text>
              <View style={{ width: 34 }} />
            </Animated.View>
            <Animated.View entering={reduce ? undefined : FadeIn.duration(150)} exiting={reduce ? undefined : FadeOut.duration(150)} style={[styles.bottom, { paddingBottom: insets.bottom + 12 }]}>
              <Text style={Type.headline}>{describeDetection(item)}</Text>
              <Text style={[Type.subhead, { color: Colors.secondaryLabel, marginTop: 2 }]}>
                {item.resolved_camera_code ?? 'Unknown camera'} · {formatCaptureTime(captureTimeOf(item))}
              </Text>
              <Text style={[Type.footnote, { color: Colors.tertiaryLabel, marginTop: 2 }]}>
                {[
                  item.banner_temp_f != null ? `${Math.round(item.banner_temp_f)}°F` : null,
                  item.stage1_confidence != null ? `${Math.round(item.stage1_confidence * 100)}% confident` : null,
                  item.capture_time_source && item.capture_time_source !== 'banner' ? 'time approximate' : null,
                ].filter(Boolean).join(' · ')}
              </Text>
            </Animated.View>
          </>
        ) : null}
      </View>
    </Modal>
  );
}

function ZoomPage({ detection, url, width, height, onTap, onDismiss }: {
  detection: Detection;
  url?: string;
  width: number;
  height: number;
  onTap: () => void;
  onDismiss: () => void;
}) {
  const scrollRef = useRef<ScrollView>(null);
  const zoom = useRef(1);
  const lastTap = useRef(0);
  const singleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (singleTimer.current) clearTimeout(singleTimer.current); }, []);

  const handleTap = useCallback((x: number, y: number) => {
    const now = Date.now();
    if (now - lastTap.current < DOUBLE_TAP_MS) {
      // Double tap: zoom into the tapped point, or back out if already zoomed.
      lastTap.current = 0;
      if (singleTimer.current) clearTimeout(singleTimer.current);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      if (zoom.current > 1.05) {
        scrollRef.current?.scrollResponderZoomTo({ x: 0, y: 0, width, height, animated: true });
      } else {
        const w = width / 2.5;
        const h = height / 2.5;
        scrollRef.current?.scrollResponderZoomTo({ x: x - w / 2, y: y - h / 2, width: w, height: h, animated: true });
      }
      return;
    }
    lastTap.current = now;
    singleTimer.current = setTimeout(onTap, DOUBLE_TAP_MS);
  }, [width, height, onTap]);

  return (
    <ScrollView
      ref={scrollRef}
      style={{ width, height }}
      contentContainerStyle={{ width, height }}
      maximumZoomScale={MAX_ZOOM}
      minimumZoomScale={1}
      bouncesZoom
      centerContent
      alwaysBounceVertical
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={16}
      onScroll={(e) => { zoom.current = e.nativeEvent.zoomScale ?? 1; }}
      onScrollEndDrag={(e) => {
        // Swipe down (or up) to close, only when not zoomed — a zoomed photo's
        // vertical drag is a pan.
        const { contentOffset, velocity, zoomScale } = e.nativeEvent;
        if ((zoomScale ?? 1) > 1.05) return;
        if (Math.abs(contentOffset.y) > 90 || Math.abs(velocity?.y ?? 0) > 1.4) onDismiss();
      }}
    >
      <Pressable onPress={(e) => handleTap(e.nativeEvent.locationX, e.nativeEvent.locationY)} style={{ width, height }}>
        {url ? (
          <Image
            source={{ uri: url, cacheKey: photoCacheKey(detection) }}
            recyclingKey={String(detection.id)}
            style={{ width, height }}
            contentFit="contain"
            transition={120}
            accessibilityLabel={describeDetection(detection)}
          />
        ) : (
          <View style={[styles.missing, { width, height }]}>
            <Icon sf="photo" fallback="image-outline" size={44} color={Colors.tertiaryLabel} weight="light" />
            <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>Photo not in storage</Text>
          </View>
        )}
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  top: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 10,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  counter: { color: Colors.label, fontWeight: '600' },
  roundBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 20,
    paddingTop: 14,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  missing: { alignItems: 'center', justifyContent: 'center', gap: 10 },
});
