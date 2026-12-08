// Customer testimonials shown on the public home page. Added by admins (Admin → Testimonials) from
// real customer feedback; only published ones are shown, and the section is hidden when there are none.
import mongoose from 'mongoose';

const testimonialSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  role: { type: String, trim: true, maxlength: 80, default: '' },      // e.g. "Trader since 2024"
  quote: { type: String, required: true, trim: true, maxlength: 600 },
  rating: { type: Number, min: 1, max: 5, default: 5 },
  published: { type: Boolean, default: true, index: true },
  sortOrder: { type: Number, default: 0 }
}, { timestamps: true });

const Testimonial = mongoose.models.Testimonial || mongoose.model('Testimonial', testimonialSchema);
export default Testimonial;
