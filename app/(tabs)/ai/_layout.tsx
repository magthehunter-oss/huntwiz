import { Stack } from 'expo-router';
import { inlineTitleHeader } from '../../../constants/navigation';
import { Build17Colors } from '../../../constants/Build17';

export default function AIStack() {
  return (
    <Stack screenOptions={{
      ...inlineTitleHeader,
      headerTransparent: false,
      headerStyle: { backgroundColor: Build17Colors.background },
      contentStyle: { backgroundColor: Build17Colors.background },
    }}>
      <Stack.Screen name="index" options={{ title: 'Hunt Wizard AI' }} />
    </Stack>
  );
}
