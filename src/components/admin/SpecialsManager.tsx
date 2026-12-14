import React, { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';

interface Special {
  id: number;
  title: string;
  description: string;
  discount_type: string;
  discount_amount: number;
  start_time: string;
  end_time: string;
  days_of_week: string[];
  active: boolean;
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const emptyForm = {
  title: '',
  description: '',
  discount_type: 'percentage',
  discount_amount: 0,
  start_time: '17:00',
  end_time: '22:00',
  days_of_week: ['Friday', 'Saturday'],
  active: true
};

function timeInputValue(value: string | null | undefined): string {
  if (!value) return '';
  return value.slice(0, 5);
}

export default function SpecialsManager() {
  const [specials, setSpecials] = useState<Special[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [formData, setFormData] = useState(emptyForm);

  useEffect(() => {
    fetchSpecials();
  }, []);

  const fetchSpecials = async () => {
    const { data, error } = await supabase
      .from('specials')
      .select('*')
      .order('created_at', { ascending: false });

    if (!error && data) {
      setSpecials(data);
    }
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setFormData(emptyForm);
    setError('');
  };

  const startEdit = (special: Special) => {
    setEditingId(special.id);
    setShowForm(true);
    setError('');
    setSuccess('');
    setFormData({
      title: special.title,
      description: special.description,
      discount_type: special.discount_type || 'deal',
      discount_amount: Number(special.discount_amount) || 0,
      start_time: timeInputValue(special.start_time) || '17:00',
      end_time: timeInputValue(special.end_time) || '22:00',
      days_of_week: special.days_of_week ?? [],
      active: special.active
    });
  };

  const handleSaveSpecial = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    const payload = {
      title: formData.title,
      description: formData.description,
      discount_type: formData.discount_type,
      discount_amount: formData.discount_amount,
      start_time: formData.start_time,
      end_time: formData.end_time,
      days_of_week: formData.days_of_week,
      active: formData.active
    };

    const { error } = editingId
      ? await supabase.from('specials').update(payload).eq('id', editingId)
      : await supabase.from('specials').insert([payload]);

    if (error) {
      setError(error.message);
    } else {
      setSuccess(editingId ? 'Special updated.' : 'Special created successfully!');
      closeForm();
      fetchSpecials();
    }
  };

  const handleToggleActive = async (special: Special) => {
    setError('');
    setSuccess('');
    const { error } = await supabase.from('specials').update({ active: !special.active }).eq('id', special.id);
    if (error) {
      setError(error.message);
    } else {
      setSuccess(special.active ? 'Special turned off.' : 'Special is now active.');
      fetchSpecials();
    }
  };

  const handleDeleteSpecial = async (id: number) => {
    if (confirm('Delete this special?')) {
      await supabase.from('specials').delete().eq('id', id);
      fetchSpecials();
    }
  };

  return (
    <div className="section-card">
      <div className="section-header">
        <h2>Manage Specials & Promotions</h2>
        <button onClick={() => (showForm ? closeForm() : setShowForm(true))} className="form-button-small">
          {showForm ? 'Cancel' : '+ Create Special'}
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleSaveSpecial} className="form-stack">
          <input
            type="text"
            placeholder="Special Title (e.g., Wings Night)"
            value={formData.title}
            onChange={(e) => setFormData({...formData, title: e.target.value})}
            required
            className="form-input"
          />
          <textarea
            placeholder="Description"
            value={formData.description}
            onChange={(e) => setFormData({...formData, description: e.target.value})}
            required
            className="form-textarea"
            rows={2}
          />
          <div className="form-grid">
            <select
              value={formData.discount_type}
              onChange={(e) => setFormData({...formData, discount_type: e.target.value})}
              className="form-input"
            >
              <option value="percentage">Percentage Off</option>
              <option value="fixed">$ Off</option>
              <option value="deal">Special Deal</option>
            </select>
            <input
              type="number"
              placeholder="Discount Amount"
              value={formData.discount_amount}
              onChange={(e) => setFormData({...formData, discount_amount: parseFloat(e.target.value)})}
              step="0.01"
              className="form-input"
            />
          </div>
          <div className="form-grid">
            <input
              type="time"
              value={formData.start_time}
              onChange={(e) => setFormData({...formData, start_time: e.target.value})}
              className="form-input"
            />
            <input
              type="time"
              value={formData.end_time}
              onChange={(e) => setFormData({...formData, end_time: e.target.value})}
              className="form-input"
            />
          </div>
          <div className="days-selector">
            <label>Days of Week:</label>
            <div className="days-grid">
              {DAYS.map(day => (
                <label key={day} className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={formData.days_of_week.includes(day)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setFormData({
                          ...formData,
                          days_of_week: [...formData.days_of_week, day]
                        });
                      } else {
                        setFormData({
                          ...formData,
                          days_of_week: formData.days_of_week.filter(d => d !== day)
                        });
                      }
                    }}
                  />
                  {day.slice(0, 3)}
                </label>
              ))}
            </div>
          </div>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={formData.active}
              onChange={(e) => setFormData({ ...formData, active: e.target.checked })}
            />
            Active (shown on the public specials page)
          </label>
          <button type="submit" className="form-button">{editingId ? 'Save Special' : 'Create Special'}</button>
        </form>
      )}

      {error && <div className="error-message">{error}</div>}
      {success && <div className="success-message">{success}</div>}

      <div className="grid-layout">
        {specials.map((special) => (
          <div key={special.id} className="card-item">
            <h4>{special.title}</h4>
            <p>{special.description}</p>
            <div className="special-details">
              <p><strong>Discount:</strong> {special.discount_type === 'percentage' ? `${special.discount_amount}% off` : special.discount_type === 'fixed' ? `$${special.discount_amount} off` : 'Special deal'}</p>
              <p><strong>Time:</strong> {special.start_time} - {special.end_time}</p>
              <p><strong>Days:</strong> {(special.days_of_week ?? []).join(', ') || 'Any day'}</p>
              <p><strong>Status:</strong> {special.active ? '✅ Active' : '❌ Inactive'}</p>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" onClick={() => startEdit(special)} className="form-button-small">
                Edit
              </button>
              <button type="button" onClick={() => handleToggleActive(special)} className="form-button-small">
                {special.active ? 'Turn off' : 'Turn on'}
              </button>
              <button
                type="button"
                onClick={() => handleDeleteSpecial(special.id)}
                className="delete-button-small"
              >
                Delete
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
