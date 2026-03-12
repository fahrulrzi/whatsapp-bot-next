import type { NextApiRequest, NextApiResponse } from 'next';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
    process.env.SUPABASE_URL!, 
    process.env.SUPABASE_KEY!
);

// Bikin interface buat notifikasi Midtrans biar enak ngeceknya
interface MidtransNotification {
    transaction_status: string;
    order_id: string;
    gross_amount: string;
    [key: string]: unknown; // Untuk field lain yang gak kita pakai
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== 'POST') return res.status(405).end();

    const notif = req.body as MidtransNotification;
    
    try {
        if (notif.transaction_status === 'settlement' || notif.transaction_status === 'capture') {
            const orderId = notif.order_id; 
            const noWa = orderId.split('-')[1];

            const { data: trx } = await supabase
                .from('transactions')
                .select('status')
                .eq('order_id', orderId)
                .single();

            if (trx && trx.status === 'pending') {
                await supabase
                    .from('transactions')
                    .update({ status: 'success' })
                    .eq('order_id', orderId);

                const { data: user } = await supabase
                    .from('users')
                    .select('coin')
                    .eq('no_wa', noWa)
                    .single();
                
                if (user) {
                    await supabase
                        .from('users')
                        .update({ coin: user.coin + 10 })
                        .eq('no_wa', noWa);
                }
            }
        }

        // Wajib balas 200 OK
        res.status(200).json({ status: 'success' });
    } catch (error) {
        console.error("Webhook Error:", error);
        // Tetep balas 200 ke Midtrans biar gak di-retry terus-terusan kalau errornya ada di logic kita
        res.status(200).json({ status: 'error', message: 'Internal Server Error' }); 
    }
}