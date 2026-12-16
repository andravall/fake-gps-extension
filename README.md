# Fake Location

Ekstensi Chrome sederhana untuk mengganti koordinat yang diterima situs melalui Geolocation API. Popup menerima pasangan latitude dan longitude dalam satu kolom.

1. Buka `chrome://extensions`, aktifkan **Developer mode**, lalu pilih **Load unpacked** dan folder ini.
2. Di Google Maps, klik kanan titik tujuan dan salin pasangan koordinatnya. Angka pertama adalah latitude, angka kedua longitude.
3. Klik ikon ekstensi, tempel pasangan tersebut ke kolom **Latitude, Longitude**, misalnya `-7.280031768790408, 112.79311753643455`, lalu klik **Aktifkan**.
4. Muat ulang tab tujuan jika situs sudah membaca lokasi sebelum ekstensi diaktifkan. Untuk menguji di `mylocation.org`, buka **Browser Geolocation**, klik **Start Test**, dan lihat latitude serta longitude di bagian itu. Angka pada **Public IP Address** tidak akan berubah.
5. Klik **Nonaktifkan** untuk kembali memakai Geolocation API asli. Status aktif otomatis hilang ketika jendela Chrome terakhir ditutup atau browser dimulai ulang; koordinat terakhir tetap tersimpan untuk dipakai lagi.
6. Anda juga dapat menyimpan koordinat favorit di bagian **Lokasi Tersimpan** serta membatasi spoof hanya untuk domain tertentu melalui **Cakupan Situs → Daftar Situs**.

Ekstensi tidak mengubah alamat IP atau GPS perangkat. Chrome tetap dapat meminta izin lokasi, dan beberapa situs menggunakan sumber lokasi selain Geolocation API. Halaman internal Chrome dan Chrome Web Store tidak dapat diubah oleh ekstensi ini.
