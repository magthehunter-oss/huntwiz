import { Stack } from 'expo-router';
import { largeTitleHeader } from '../../../constants/navigation';

export default function PhotosStack() {
  return (
    <Stack screenOptions={largeTitleHeader}>
      <Stack.Screen name="index" options={{ title: 'Photos' }} />
    </Stack>
  );
}
