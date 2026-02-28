import express from 'express';
import path from 'path';

const PORT = parseInt(process.env.PORT || '8080', 10);

const app = express();
const publicDir = path.resolve(process.cwd(), 'public');

app.use(express.static(publicDir));

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    mode: 'demo',
    port: PORT,
    publicDir,
  });
});

app.listen(PORT, () => {
  console.log(`[demo] frontend ready at http://localhost:${PORT}/demo/`);
});
