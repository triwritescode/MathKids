// Jest global setup (see package.json "jest"). AsyncStorage has no native
// module under Jest — use the library's in-memory mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

// No test talks to a real Supabase. Each suite reaches the shared fake via
// jest.requireMock('@/lib/supabase').__mock (see test/supabase-mock.ts).
jest.mock('@/lib/supabase', () => {
  const { createSupabaseMock } = require('./test/supabase-mock');
  const handlers = {};
  const mock = createSupabaseMock(handlers);
  return { supabase: mock.client, __mock: mock, __handlers: handlers };
});
