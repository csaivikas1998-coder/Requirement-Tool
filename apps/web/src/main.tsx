import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { ApiError } from './api';
import { toast } from './components/Toast';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, retry: (n, e) => !(e instanceof ApiError) && n < 2 } },
  mutationCache: new MutationCache({
    onError: (e) => {
      if (e instanceof ApiError && e.isVersionConflict) {
        toast('Someone else changed this since you loaded it. The latest version has been loaded; please re-apply your change.');
        void queryClient.invalidateQueries();
      } else {
        toast(e.message);
      }
    },
  }),
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
