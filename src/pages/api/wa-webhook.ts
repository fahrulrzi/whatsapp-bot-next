import type { NextApiRequest, NextApiResponse } from "next";
import { createClient } from "@supabase/supabase-js";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
// Pakai require karena midtrans-client gak punya tipe TS bawaan
import midtransClient from "midtrans-client";

// Pastikan env variable ada pakai tanda seru (!) atau fallback
const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_KEY!,
);

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
});

const snap = new midtransClient.Snap({
  isProduction: false,
  serverKey: process.env.MIDTRANS_SERVER_KEY!,
  clientKey: process.env.MIDTRANS_CLIENT_KEY!,
});

// Interface untuk request body dari Railway
interface WebhookBody {
  from: string;
  pesan: string;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") return res.status(405).end();

  const { from, pesan } = req.body as WebhookBody;

  // Kalau body kosong, langsung return biar gak error
  if (!from || !pesan) return res.status(400).json({ error: "Bad Request" });

  const noWa = from.replace("@c.us", "");

  try {
    // 1. CEK ATAU BUAT USER BARU (FREE TRIAL)
    let { data: user } = await supabase
      .from("users")
      .select("*")
      .eq("no_wa", noWa)
      .single();

    if (!user) {
      const { data: newUser } = await supabase
        .from("users")
        .insert([{ no_wa: noWa }])
        .select()
        .single();
      user = newUser;

      if (pesan === "halo" || pesan === "p") {
        return res.status(200).json({
          action: "reply_text",
          text: `🎉 Selamat datang! Lo dapet 3 KOIN GRATIS buat nyobain bot ini.\n\nKetik nama stiker untuk ambil. Ketik /topup kalau koin habis.`,
        });
      }
    }

    // 2. FITUR TOPUP (MIDTRANS)
    if (pesan.startsWith("/topup")) {
      const orderId = `TOPUP-${noWa}-${Date.now()}`;
      const amount = 5000;

      await supabase.from("transactions").insert([
        {
          order_id: orderId,
          no_wa: noWa,
          gross_amount: amount,
          status: "pending",
        },
      ]);

      const transactionDetails = {
        transaction_details: { order_id: orderId, gross_amount: amount },
        customer_details: { first_name: "User WA", phone: noWa },
      };

      const transaction = await snap.createTransaction(transactionDetails);

      return res.status(200).json({
        action: "reply_text",
        text: `Silakan bayar Rp ${amount} (Dapet 10 Koin).\n\nKode Order: *${orderId}*\n*(Simpan kode ini jika ada kendala)*\n\nKlik link ini buat bayar pakai QRIS / Gopay / Transfer:\n${transaction.redirect_url}`,
      });
    }

    // 3. FITUR CEK SALDO
    if (pesan === "/saldo") {
      return res.status(200).json({
        action: "reply_text",
        text: `💰 Sisa Koin lo saat ini: *${user.coin} Koin*\n\n(1 Koin = 1 Stiker). Ketik /topup jika koin habis.`,
      });
    }

    // 4. FITUR CEK LIST STIKER
    if (pesan === "/list") {
      const { data } = await supabase.from("stickers").select("keyword");
      const list =
        data?.map((s) => `- !${s.keyword}`).join("\n") || "Belum ada stiker.";

      return res.status(200).json({
        action: "reply_text",
        text: `*Katalog Stiker VVIP:*\n\n${list}\n\nKetik sesuai nama di atas (pakai tanda seru) buat ngambil stikernya.`,
      });
    }

    // 5. FITUR PANGGIL STIKER (MENGGUNAKAN PREFIX !)
    if (pesan.startsWith("!")) {
      const keyword = pesan.substring(1).trim(); // Menghilangkan tanda ! dan spasi

      const { data: sticker } = await supabase
        .from("stickers")
        .select("filename")
        .eq("keyword", keyword)
        .single();

      if (sticker) {
        if (user.coin <= 0) {
          return res.status(200).json({
            action: "reply_text",
            text: `❌ Koin lo habis, ngab! Sisa koin: 0.\nKetik /topup buat isi ulang dan dapetin stiker lagi.`,
          });
        }

        // Potong koin
        await supabase
          .from("users")
          .update({ coin: user.coin - 1 })
          .eq("no_wa", noWa);

        // Ambil file dari R2 Cloudflare
        const r2Res = await s3.send(
          new GetObjectCommand({
            Bucket: process.env.R2_BUCKET_NAME!,
            Key: sticker.filename,
          }),
        );
        const byteArray = await r2Res.Body?.transformToByteArray();
        if (!byteArray) throw new Error("Gagal mengambil file");

        const base64Data = Buffer.from(byteArray).toString("base64");

        return res.status(200).json({
          action: "send_sticker",
          base64: base64Data,
        });
      } else {
        return res.status(200).json({
          action: "reply_text",
          text: `❌ Stiker "!${keyword}" nggak ketemu di database. Ketik /list buat ngecek.`,
        });
      }
    }

    // 6. HELP
    if (pesan === "/help") {
      return res.status(200).json({
        action: "reply_text",
        text: `👋 Hai, ${user.name}!\n\nKetik /list buat ngecek list stiker yang ada.\nKetik /saldo buat ngecek saldo.\nKetik /topup buat isi ulang koin.\nKetik /help buat ngecek daftar perintah.`,
      });
    }

    // 7. SAPA PENGECHAT
    if (
      pesan === "halo" ||
      pesan === "hi" ||
      pesan === "hello" ||
      pesan === "hey" ||
      pesan === "helo" ||
      pesan === "p"
    ) {
      return res.status(200).json({
        action: "reply_text",
        text: `Halo, ${user.name}!\n\nKetik /list buat ngecek list stiker yang ada.\nKetik /saldo buat ngecek saldo.\nKetik /topup buat isi ulang koin.\nKetik /help buat ngecek daftar perintah.`,
      });
    }

    return res.status(200).json({ action: "ignore" });
  } catch (error) {
    console.error("Internal Error:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
}
