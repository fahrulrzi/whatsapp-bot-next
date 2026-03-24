import type { NextApiRequest, NextApiResponse } from "next";
import { createClient } from "@supabase/supabase-js";
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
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
  noWa: string;
  pesan: string;
  media?: string;
  mediaType?: string;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") return res.status(405).end();

  const { from, noWa, pesan, media, mediaType } = req.body as WebhookBody;
  const ADMIN_NUMBER1 = process.env.ADMIN_NUMBER1;
  const ADMIN_NUMBER2 = process.env.ADMIN_NUMBER2;

  // Kalau body kosong, langsung return biar gak error
  if (!from || !pesan) return res.status(400).json({ error: "Bad Request" });

  // const noWa = from.replace("@c.us", "");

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

      if (pesan === "halo" || pesan === "p" || pesan === "test") {
        return res.status(200).json({
          action: "reply_text",
          text: `🎉 Selamat datang! Lo dapet 3 KOIN GRATIS buat nyobain bot ini.\n\nKetik /help buat ngecek daftar perintah.`,
        });
      }
    }

    // ! only admin
    if (pesan.startsWith("/add ")) {
      // Validasi Keamanan: Cek apakah nomor ini adalah Admin
      if (noWa !== ADMIN_NUMBER1 || noWa !== ADMIN_NUMBER2) {
        return res.status(200).json({
          action: "reply_text",
          text: "⛔ Akses Ditolak: Fitur ini cuma buat Owner bot! ini no wa lu: " + noWa,
        });
      }

      const keyword = pesan.replace("/add ", "").trim();

      if (!media || mediaType !== "image/webp") {
        return res.status(200).json({
          action: "reply_text",
          text: "❌ Bos, lu harus nge-reply sebuah *Stiker* pake command /add <nama>.",
        });
      }

      try {
        // A. Upload file stiker dari Railway ke Cloudflare R2
        const filename = `stiker-${Date.now()}.webp`;
        const buffer = Buffer.from(media, "base64");

        await s3.send(
          new PutObjectCommand({
            Bucket: process.env.R2_BUCKET_NAME!,
            Key: filename,
            Body: buffer,
            ContentType: "image/webp",
          }),
        );

        // B. Simpan ke database Supabase
        await supabase
          .from("stickers")
          .upsert(
            { keyword: keyword, filename: filename },
            { onConflict: "keyword" },
          );

        return res.status(200).json({
          action: "reply_text",
          text: `✅ Berhasil Boss! Stiker tersimpan di Cloud dengan nama: *!${keyword}*`,
        });
      } catch (e) {
        console.error(e);
        return res.status(200).json({
          action: "reply_text",
          text: "❌ Gagal nyimpen stiker ke Cloudflare/Supabase.",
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
      const keyword = pesan.substring(1).trim();

      const { data: sticker } = await supabase
        .from("stickers")
        .select("filename")
        .eq("keyword", keyword)
        .single();

      if (sticker) {
        if (user.coin <= 0) {
          return res.status(200).json({
            action: "reply_text",
            text: `❌ Koin habis, ngab! Ketik /topup buat dapetin koin lagi.`,
          });
        }

        await supabase
          .from("users")
          .update({ coin: user.coin - 1 })
          .eq("no_wa", noWa);

        const r2Res = await s3.send(
          new GetObjectCommand({
            Bucket: process.env.R2_BUCKET_NAME!,
            Key: sticker.filename,
          }),
        );
        const byteArray = await r2Res.Body?.transformToByteArray();
        if (!byteArray) throw new Error("Gagal mengambil file");

        const base64Data = Buffer.from(byteArray).toString("base64");

        return res
          .status(200)
          .json({ action: "send_sticker", base64: base64Data });
      } else {
        return res.status(200).json({
          action: "reply_text",
          text: `❌ Stiker "!${keyword}" belum ada di database.`,
        });
      }
    }

    // 6. FITUR BUAT STIKER WA
    // 1. FITUR AUTO-MAKE STIKER (Buat Semua Orang - Potong Koin)
    if (pesan === "/stiker") {
      if (!media) {
        return res.status(200).json({
          action: "reply_text",
          text: "❌ Kirim gambar/GIF dengan caption /stiker, atau reply gambarnya.",
        });
      }

      // VALIDASI: Cuma boleh gambar (jpeg/png/webp) atau GIF (WA mendeteksi GIF sebagai video/mp4)
      if (!mediaType?.includes("image/") && mediaType !== "video/mp4") {
        return res.status(200).json({
          action: "reply_text",
          text: "❌ Keamanan: Cuma bisa bikin stiker dari Gambar atau GIF doang, ngab!",
        });
      }

      // Cek koin
      if (user.coin <= 0) {
        return res.status(200).json({
          action: "reply_text",
          text: "❌ Koin lo habis buat bikin stiker! Sisa: 0. Ketik /topup dulu.",
        });
      }

      // Potong 1 Koin di Supabase
      await supabase
        .from("users")
        .update({ coin: user.coin - 1 })
        .eq("no_wa", noWa);

      // Karena bot WA library bisa konversi base64 gambar langsung jadi stiker, kita langsung balikin file-nya
      return res.status(200).json({
        action: "send_sticker",
        base64: media,
      });
    }

    // 6. HELP
    if (pesan === "/help") {
      return res.status(200).json({
        action: "reply_text",
        text: `👋 Hai, ${noWa}!\n\nKetik /list buat ngecek list stiker yang ada.\n Ketik !nama stiker buat ngambil stiker.\nKetik /saldo buat ngecek saldo.\nKetik /topup buat isi ulang koin.\nKetik /help buat ngecek daftar perintah.`,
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
        text: `Halo, ${noWa}!\n\nKetik /list buat ngecek list stiker yang ada.\nKetik /saldo buat ngecek saldo.\nKetik /topup buat isi ulang koin.\nKetik /help buat ngecek daftar perintah.`,
      });
    }

    return res.status(200).json({ action: "ignore" });
  } catch (error) {
    console.error("Internal Error:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
}
