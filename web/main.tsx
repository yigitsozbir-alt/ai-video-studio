import '../src/phone/buffer.ts';
import { createRoot } from 'react-dom/client';
import '../src/app/globals.css';
import { App } from '../src/phone/App.tsx';

createRoot(document.getElementById('app')!).render(<App />);
