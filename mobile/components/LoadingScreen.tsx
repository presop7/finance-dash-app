import { useEffect, useRef, useState } from "react";
import { Animated, Easing, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { ColorsType, lightColors } from "../constants/colors";
import { useThemeColors, getThemedStyles } from "../hooks/useThemeColors";
import { FONT } from "../constants/typography";

// While the data loads (a cold server can take up to a minute): the icon
// breathing, a rotating phrase and a bar that creeps toward 90%. The bar is
// a guess, not real progress, so it never reaches the end by itself.
// Once `done`, it plays its finish (bar fills, "Ready!" drops in, the screen
// slides up) over the app, which is already drawing underneath, then calls
// onFinished so the parent removes it. Shown only a blink (a cached launch)?
// No show: it's removed at once. A brand-new account (`welcome`) always gets
// the whole show, held at least WELCOME_MS so a second phrase comes up.
// True while the loading screen covers a signed-in app. For what's drawn
// outside it (the floating tips sit above the whole navigator, so no layer
// number keeps them under it): they wait until it's gone.
export const useLoadingCover = create(() => ({ covered: true }));

const PHRASE_MS = 2800;
const BAR_MS = 60000;
const BAR_W = 200;
const MIN_SHOWN_FOR_OUTRO_MS = 600;
const WELCOME_MS = 3500;

type Props = { note?: string; done?: boolean; welcome?: boolean; onFinished?: () => void };

export default function LoadingScreen({ note, done = false, welcome = false, onFinished }: Props) {
  const { t } = useTranslation();
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);
  const { height } = useWindowDimensions();
  const phrases = Object.values(t("app.loadingPhrases", { returnObjects: true }) as Record<string, string>);

  const breath = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(1)).current;
  const drop = useRef(new Animated.Value(0)).current;
  const bar = useRef(new Animated.Value(0)).current;
  const slide = useRef(new Animated.Value(0)).current;
  const shownAt = useRef(Date.now()).current;
  const [index, setIndex] = useState(0);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!done) return;
    const shownFor = Date.now() - shownAt;
    if (!welcome && shownFor < MIN_SHOWN_FOR_OUTRO_MS) {
      onFinished?.();
      return;
    }
    const timer = setTimeout(() => {
      bar.stopAnimation();
      fade.stopAnimation();
      setReady(true);
      fade.setValue(0);
      drop.setValue(-14);
      Animated.sequence([
        Animated.parallel([
          Animated.timing(bar, { toValue: 1, duration: 350, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
          Animated.timing(fade, { toValue: 1, duration: 300, useNativeDriver: true }),
          Animated.spring(drop, { toValue: 0, friction: 5, useNativeDriver: true }),
        ]),
        Animated.delay(450),
        Animated.timing(slide, { toValue: -height, duration: 450, easing: Easing.in(Easing.cubic), useNativeDriver: true }),
      ]).start(() => onFinished?.());
    }, welcome ? Math.max(0, WELCOME_MS - shownFor) : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  // Breathing, creeping bar and phrases run until the finish starts.
  useEffect(() => {
    if (ready) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(breath, { toValue: 0, duration: 1200, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ])
    );
    loop.start();
    Animated.timing(bar, { toValue: 0.9, duration: BAR_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();

    const timer = setInterval(() => {
      Animated.timing(fade, { toValue: 0, duration: 250, useNativeDriver: true }).start(({ finished }) => {
        if (!finished) return;
        setIndex((i) => i + 1);
        Animated.timing(fade, { toValue: 1, duration: 250, useNativeDriver: true }).start();
      });
    }, PHRASE_MS);
    return () => {
      loop.stop();
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const scale = breath.interpolate({ inputRange: [0, 1], outputRange: [1, 1.07] });
  // Slides a full-width fill in from the left: 0 → 1 is empty → full.
  const translateX = bar.interpolate({ inputRange: [0, 1], outputRange: [-BAR_W, 0] });

  return (
    <Animated.View style={[styles.container, { transform: [{ translateY: slide }] }]}>
      <Animated.Image source={require("../assets/icon.png")} style={[styles.logo, { transform: [{ scale }] }]} />
      <Animated.Text style={[styles.phrase, { opacity: fade, transform: [{ translateY: drop }] }]}>
        {ready ? t("app.loadingReady") : phrases[index % phrases.length]}
      </Animated.Text>
      <View style={styles.track}>
        <Animated.View style={[styles.fill, { transform: [{ translateX }] }]}>
          <LinearGradient
            colors={[lightColors.income, lightColors.heroIncome]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      </View>
      {note && !ready ? <Text style={styles.note}>{note}</Text> : null}
    </Animated.View>
  );
}

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
    container: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: 16,
      backgroundColor: Colors.surface,
      paddingHorizontal: 32,
    },
    logo: { width: 88, height: 88, borderRadius: 20 },
    phrase: {
      fontSize: FONT.body,
      fontWeight: "600",
      color: Colors.textPrimary,
      textAlign: "center",
      minHeight: 24,
    },
    track: {
      width: BAR_W,
      height: 6,
      borderRadius: 3,
      overflow: "hidden",
      backgroundColor: Colors.surfaceSecondary,
    },
    fill: { width: BAR_W, height: "100%" },
    note: {
      fontSize: FONT.small,
      color: Colors.textSecondary,
      textAlign: "center",
    },
  });
}
