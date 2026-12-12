import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Appearance, Platform, useColorScheme } from 'react-native';
import { io } from './storage/io';

export const lightColors = {
  paper: '#FFFFFF', background: '#F6F9F8', ink: '#15373E', text: '#2B4850', muted: '#536C72',
  teal: '#086D63', paleTeal: '#DBF1E9', blue: '#E8EFF3', line: '#D9E4E2', red: '#A93447', paleRed: '#FBECEF',
  sky: '#E2F3F0', gold: '#966017', sand: '#FAEDD5', violet: '#65509C', lilac: '#EEEAF9',
  onAccent: '#FFFFFF', scrim: 'rgba(10,25,35,0.56)', hero: '#173D47', heroText: '#F1FAF8',
};
export type Colors = typeof lightColors;
export const darkColors: Colors = {
  paper: '#1A2B32', background: '#101D23', ink: '#F1F7F4', text: '#D6E3E3', muted: '#AAC0C3',
  sky: '#203C47', gold: '#FFD48E', sand: '#43392D', violet: '#D0BCFF', lilac: '#37314F',
  teal: '#79D9C3', paleTeal: '#203E39', blue: '#24343E', line: '#354650', red: '#FFA6B1', paleRed: '#402A34',
  onAccent: '#103D35', scrim: 'rgba(0,0,0,0.72)', hero: '#203B40', heroText: '#ECFAF7',
};
export type ThemeMode = 'system' | 'light' | 'dark';
interface ThemeValue { colors: Colors; isDark: boolean; mode: ThemeMode; setMode: (mode: ThemeMode) => void; error: string }
const ThemeContext = createContext<ThemeValue>({ colors: lightColors, isDark: false, mode: 'system', setMode: () => {}, error: '' });
export const useTheme = () => useContext(ThemeContext);
export function ThemeProvider({ children }: React.PropsWithChildren) {
  const system = useColorScheme();
  const [mode, setValue] = useState<ThemeMode>('system'); const [error, setError] = useState('');
  const revision = useRef(0); const saves = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => { let active = true;
    io.read('appearance.json').then(text => {
      if (!active || revision.current || !text) return;
      const value = JSON.parse(text).mode;
      if (['system', 'light', 'dark'].includes(value)) setValue(value);
    }).catch(() => active && setError('Appearance could not be loaded. Choose a theme to save it again.'));
    return () => { active = false; };
  }, []);
  useEffect(() => { if (Platform.OS !== 'web') Appearance.setColorScheme(mode === 'system' ? 'unspecified' : mode); }, [mode]);
  const isDark = mode === 'dark' || (mode === 'system' && system === 'dark');
  const value = useMemo<ThemeValue>(() => ({ colors: isDark ? darkColors : lightColors, isDark, mode, error,
    setMode(next) {
      revision.current++; setValue(next); setError('');
      saves.current = saves.current.catch(() => {}).then(() => io.write('appearance.json', JSON.stringify({ mode: next })))
        .catch(() => setError('Appearance changed, but could not be saved. Try again.'));
    },
  }), [isDark, mode, error]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
