import { Stack } from 'expo-router';
import { inlineTitleHeader, largeTitleHeader } from '../../../constants/navigation';

// Home's own navigation stack, so Settings, Privacy and Cameras push INSIDE the
// Home tab — tab bar still visible, swipe-back works — the way a Settings page
// pushes inside any Apple app's tab.
export default function HomeStack() {
  return (
    <Stack screenOptions={largeTitleHeader}>
      {/* Home draws its own hero illustration instead of a bar. */}
      <Stack.Screen name="index" options={{ headerShown: false, title: 'Home' }} />
      <Stack.Screen name="settings" options={{ title: 'Settings' }} />
      <Stack.Screen name="cameras" options={{ title: 'Cameras & Stands' }} />
      <Stack.Screen name="planner/index" options={{ title: 'Hunt Planner' }} />
      <Stack.Screen name="planner/[id]" options={{ ...inlineTitleHeader, title: 'Trip' }} />
      <Stack.Screen name="privacy" options={{ ...inlineTitleHeader, title: 'Privacy Policy' }} />
    </Stack>
  );
}
